import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, copyFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { Channel, POLICY } from '../../src/core/channel.mjs';

const run = promisify(execFile);
const moduleUrl = new URL('../../src/core/channel.mjs', import.meta.url).href;
function fixture(t, overrides = {}, realTime = false) {
  const root = mkdtempSync(join(tmpdir(), 'caoxiu-channel-test-'));
  let now = 1000000;
  const policy = { ...POLICY, endpointTtlMs: 100, leaseMs: 50, retryBaseMs: 5, maxHandlingMs: 200, ...overrides };
  const options = { clock: realTime ? Date.now : () => now, policy };
  let channel = new Channel(root, options);
  t.after(() => { channel.close(); rmSync(root, { recursive: true, force: true }); });
  return {
    root, policy, get channel() { return channel; },
    advance(ms) { now += ms; },
    reopen() { channel.close(); channel = new Channel(root, options); },
    connect(who = 'codex', sessionId = who) {
      return channel.connect({ agent: who, sessionId,
        sessionName: who === 'pi' ? '测试 Pi' : '测试 Codex' }).owner;
    },
  };
}
const input = (key = 'task-1') => ({ to: 'pi', kind: 'request', key, subject: '只读检查', body: '核查并提供证据' });
const code = expected => error => error.code === expected;

test('Leader 仅释放已确认退出的旧 Worker 端点，并保护有效租约、记录及后续连接', async t => {
  const f = fixture(t, { leaseMs: POLICY.leaseMs, maxHandlingMs: POLICY.maxHandlingMs }, true);
  const c = f.channel;
  const leader = f.connect();
  const worker = c.registerSession({ provider: 'pi', role: 'worker', sessionId: 'stale-pi', sessionName: 'Stale Pi' });
  const other = c.connect({ provider: 'codex', role: 'worker', sessionId: 'desktop-worker', sessionName: 'Desktop Worker' });
  const diagnose = memberId => c.workerConnection(leader, { action: 'diagnose', memberId });
  assert.throws(() => c.workerConnection(other.owner, { action: 'diagnose', memberId: worker.memberId }), code('LEADER_REQUIRED'));
  const desktop = diagnose(other.memberId);
  assert.equal(desktop.processState, 'unknown');
  assert.throws(() => c.workerConnection(leader, { action: 'release', ...desktop, reason: 'unverified' }), code('WORKER_CONTROL_UNAVAILABLE'));
  const pending = c.send(leader, { ...input('retained'), toSession: worker.memberId });
  const openWorker = `import {Channel} from ${JSON.stringify(moduleUrl)};
    const c=new Channel(process.argv[1]);
    const p=c.connect({provider:'pi',role:'worker',sessionId:'stale-pi',sessionName:'Stale Pi'},{piRuntime:true});
    c.receive(p.owner); c.close();`;
  await run(process.execPath, ['--input-type=module', '-e', openWorker, f.root]);
  const old = diagnose(worker.memberId);
  assert.equal(old.processState, 'exited');
  assert.equal(old.heartbeatFresh, true);
  const release = () => c.workerConnection(leader, { action: 'release', memberId: worker.memberId,
    connectionId: old.connectionId, reason: '旧进程已退出' });
  assert.throws(release, code('WORKER_INFLIGHT'));
  const second = c.send(leader, { ...input('queued'), toSession: worker.memberId });
  c.clock = () => Date.now() + POLICY.leaseMs;
  const before = [c.get(pending.id), c.get(second.id)];
  assert.equal(release().released, true);
  assert.deepEqual([c.get(pending.id), c.get(second.id)], before);
  const newOwner = c.connect({ provider: 'pi', role: 'worker', sessionId: 'stale-pi', sessionName: 'Stale Pi' }, { piRuntime: true });
  assert.equal(newOwner.memberId, worker.memberId);
  assert.throws(release, code('WORKER_CONNECTION_CHANGED'));
  assert.equal(c.events().find(event => event.type === 'worker_endpoint_released').detail.reason, '旧进程已退出');
});

test('归档保留 Worker 历史和稳定身份，阻止派发、公告与重连，恢复后可接回', t => {
  const f = fixture(t, { leaseMs: 300, maxHandlingMs: 500 });
  const c = f.channel;
  const leader = f.connect();
  const pi = { provider: 'pi', role: 'worker', sessionId: 'archive-pi', sessionName: 'Pi Worker' };
  const worker = c.connect(pi);
  const target = { ...input('before-archive'), toSession: worker.memberId };
  const request = c.send(leader, target);
  assert.throws(() => c.setWorkerArchived(worker.memberId, true), code('SESSION_ONLINE'));
  f.advance(f.policy.endpointTtlMs);
  assert.throws(() => c.setWorkerArchived(worker.memberId, true), error =>
    error.code === 'SESSION_HAS_OPEN_MESSAGES' && error.details.pending === 1);
  const claim = c.receive(worker.owner);
  f.advance(f.policy.endpointTtlMs);
  assert.throws(() => c.setWorkerArchived(worker.memberId, true), error =>
    error.code === 'SESSION_HAS_OPEN_MESSAGES' && error.details.inflight === 1);
  c.reply(worker.owner, claim.id, claim.lease_token, { outcome: 'completed', body: '已处理' });
  c.disconnect(worker.owner);
  const archive = c.setWorkerArchived(worker.memberId, true);
  assert.equal(c.setWorkerArchived(worker.memberId, true).archivedAt, archive.archivedAt);
  assert.throws(() => c.connect(pi), code('SESSION_ARCHIVED'));
  assert.throws(() => c.send(leader, { ...target, key: 'after-archive' }), code('SESSION_ARCHIVED'));
  assert.equal(c.send(leader, target).id, request.id);
  assert.deepEqual(c.broadcast(leader, { key: 'after-archive', subject: '公告', body: '通知' }).deliveries, []);
  assert.throws(() => c.unregisterSession(worker.memberId), code('SESSION_HAS_HISTORY'));
  f.reopen();
  assert.equal(f.channel.inbox(worker.memberId)[0].status, 'acked');
  assert.equal(f.channel.status().members.find(member => member.id === worker.memberId).archived_at, archive.archivedAt);
  f.channel.setWorkerArchived(worker.memberId, false);
  assert.equal(f.channel.connect(pi).memberId, worker.memberId);
});

test('v4 观察台兼容，迁移后仍在运行的 v4 写入端也受归档约束', t => {
  const f = fixture(t);
  const leader = f.connect();
  const worker = f.channel.registerSession({ provider: 'pi', role: 'worker', sessionId: 'old-worker', sessionName: 'Old Worker' });
  const database = join(f.root, '.agent-channel', 'channel.sqlite');
  const legacy = new DatabaseSync(database);
  try {
    legacy.exec('DROP TRIGGER active_message_members; ALTER TABLE members DROP COLUMN archived_at; PRAGMA user_version=4');
    const observer = new Channel(f.root, { readOnly: true });
    try {
      assert.equal(observer.schemaVersion, 4);
      assert.equal(observer.status().members.find(member => member.id === worker.memberId).archived_at, null);
    } finally { observer.close(); }
    const reconnect = legacy.prepare('UPDATE members SET released=0 WHERE id=?');
    const enqueue = legacy.prepare(`INSERT INTO messages
      (id,sender,recipient,sender_member_id,recipient_member_id,sender_role,recipient_role,kind,subject,body,
       idempotency_key,fingerprint,created_at,expires_at,available_at)
      VALUES ('legacy','codex','pi',?,?,'leader','worker','notice','Legacy','Fixture','legacy','fingerprint',0,1,0)`);
    f.reopen();
    assert.equal(f.channel.schemaVersion, 6);
    f.channel.setWorkerArchived(worker.memberId, true);
    assert.throws(() => reconnect.run(worker.memberId), /CHECK constraint failed/);
    assert.throws(() => enqueue.run(f.channel.db.prepare('SELECT id FROM members WHERE owner=?').get(leader).id, worker.memberId), /SESSION_ARCHIVED/);
  } finally { legacy.close(); }
});

test('幂等发送、持久化、事务回复和重复确认', t => {
  const f = fixture(t);
  const codex = f.connect(), pi = f.connect('pi');
  const request = f.channel.send(codex, input());
  assert.equal(f.channel.send(codex, input()).id, request.id);
  assert.throws(() => f.channel.send(codex, { ...input(), body: '不同正文' }), code('IDEMPOTENCY_CONFLICT'));
  f.reopen();
  const claim = f.channel.receive(pi);
  assert.equal(claim.id, request.id);
  assert.equal(f.channel.receive(pi), null);
  f.reopen();
  const recovered = f.channel.recover(pi, request.id);
  assert.equal(recovered.lease_token, claim.lease_token);
  assert.equal(recovered.attempts, 1);
  const payload = { body: '核查通过，证据：测试', outcome: 'completed' };
  const reply = f.channel.reply(pi, recovered.id, recovered.lease_token, payload);
  assert.equal(f.channel.get(request.id).status, 'acked');
  assert.equal(f.channel.reply(pi, recovered.id, recovered.lease_token, payload).id, reply.id);
  const received = f.channel.receive(codex);
  assert.equal(received.reply_to, request.id);
  assert.equal(received.outcome, 'completed');
  assert.throws(() => f.channel.reply(codex, received.id, received.lease_token, payload), code('INVALID_INPUT'));
  f.channel.ack(codex, received.id, received.lease_token);
  assert.equal(f.channel.ack(codex, received.id, received.lease_token).status, 'acked');
});

test('租约 fencing 报告失效条件但不泄露 lease token', t => {
  const f = fixture(t);
  const leader = f.connect();
  const worker = f.connect('pi');
  f.channel.send(worker, { to: 'codex', kind: 'notice', key: 'lease-diagnostic', subject: '测试', body: '检查租约诊断' });
  const claim = f.channel.receive(leader);
  assert.throws(() => f.channel.markRead(leader, claim.id, 'wrong-lease-token'), error => {
    assert.equal(error.code, 'LEASE_FENCED');
    assert.match(error.message, /token/);
    assert.doesNotMatch(error.message, new RegExp(claim.lease_token));
    assert.deepEqual(error.details.failureReasons, ['token']);
    assert.equal(error.details.messageId, claim.id);
    assert.equal(error.details.memberId, f.channel.status().leader.id);
    assert.equal(error.details.message.status, 'inflight');
    assert.equal(error.details.message.recipientMatches, true);
    assert.equal(error.details.message.ownerMatches, true);
    assert.equal(error.details.message.leaseTokenMatches, false);
    assert.ok(error.details.message.leaseRemainingMs > 0);
    assert.equal(JSON.stringify(error.details).includes(claim.lease_token), false);
    assert.equal(JSON.stringify(error.details).includes(leader), false);
    return true;
  });
});

test('有限等待收到异步消息并有超时边界', async t => {
  const f = fixture(t);
  const codex = f.connect(), pi = f.connect('pi');
  const waiting = f.channel.wait(codex, { timeoutMs: 500, pollMs: 100 });
  await delay(20);
  f.channel.send(pi, { to: 'codex', kind: 'notice', key: 'async', subject: '完成', body: '结果已写入' });
  const received = await waiting;
  assert.equal(received.body, '结果已写入');
  assert.equal(await f.channel.wait(codex, { timeoutMs: 0 }), null);
});

test('项目公告投递给在线与离线登记成员，已读与消费确认分别记录', t => {
  const f = fixture(t);
  const codex = f.channel.connect({ agent: 'codex', sessionId: 'codex-session', sessionName: 'Leader', model: 'openai/gpt-test' }).owner;
  const pi = f.connect('pi');
  const worker = f.channel.registerSession({ provider: 'codex', role: 'worker', sessionId: 'worker-1', sessionName: 'Worker 1' });
  const post = { key: 'release-note-1', subject: '阶段状态', body: '已完成协议验收' };
  const sent = f.channel.broadcast(codex, post);
  assert.equal(f.channel.broadcast(codex, post).id, sent.id);
  assert.equal(sent.deliveries.length, 2);
  assert.ok(sent.deliveries.some(item => item.recipient_member_id === worker.memberId));
  assert.throws(() => f.channel.broadcast(codex, { ...post, body: '不同正文' }), code('IDEMPOTENCY_CONFLICT'));
  const claim = f.channel.receive(pi);
  assert.equal(claim.broadcast_id, sent.id);
  assert.equal(claim.read_at, null);
  f.channel.markRead(pi, claim.id, claim.lease_token);
  assert.ok(f.channel.get(claim.id).read_at);
  f.channel.ack(pi, claim.id, claim.lease_token);
  assert.equal(f.channel.getBroadcast(sent.id).deliveries.find(row => row.recipient === 'pi').status, 'acked');
  assert.equal(f.channel.getBroadcast(sent.id).deliveries.find(row => row.recipient_member_id === worker.memberId).status, 'pending');
  assert.equal(f.channel.getBroadcast(sent.id).deliveries.find(row => row.recipient_member_id === worker.memberId).read_at, null);
  const workerOwner = f.channel.connect({ provider: 'codex', role: 'worker', sessionId: 'worker-1', sessionName: 'Worker 1' }).owner;
  const workerClaim = f.channel.receive(workerOwner);
  assert.equal(workerClaim.broadcast_id, sent.id);
  f.channel.ack(workerOwner, workerClaim.id, workerClaim.lease_token);
  const workerReceipt = f.channel.get(workerClaim.id);
  assert.equal(workerReceipt.status, 'acked');
  assert.equal(workerReceipt.read_at, null);
  assert.ok(workerReceipt.acked_at);
  assert.equal(f.channel.status().members.find(row => row.role === 'leader').model, 'openai/gpt-test');
  assert.equal(f.channel.setModel(codex, 'openai/gpt-next').model, 'openai/gpt-next');
});

test('v1 数据库迁移保留已有消息并补齐 v3 多 session 字段', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'caoxiu-channel-v1-test-')));
  const policy = { ...POLICY };
  mkdirSync(join(root, '.agent-channel'), { recursive: true });
  const path = join(root, '.agent-channel', 'channel.sqlite');
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE endpoints (
      agent TEXT PRIMARY KEY, owner TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL,
      session_name TEXT NOT NULL, heartbeat_at INTEGER NOT NULL, released INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, kind TEXT NOT NULL,
      subject TEXT NOT NULL, body TEXT NOT NULL, idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
      reply_to TEXT REFERENCES messages(id), outcome TEXT, status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      available_at INTEGER NOT NULL, lease_owner TEXT, lease_token TEXT, lease_until INTEGER,
      handling_deadline INTEGER, acked_at INTEGER, last_error TEXT, UNIQUE(sender,idempotency_key)
    );
    CREATE UNIQUE INDEX one_reply ON messages(reply_to) WHERE kind='reply';
    CREATE INDEX inbox ON messages(recipient,status,available_at,created_at);
    CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL,
      message_id TEXT, actor TEXT, detail TEXT NOT NULL);
    PRAGMA user_version=1;
  `);
  legacy.prepare('INSERT INTO meta VALUES (?,?)').run('root', root);
  legacy.prepare(`INSERT INTO messages
    (id,sender,recipient,kind,subject,body,idempotency_key,fingerprint,created_at,expires_at,available_at)
    VALUES ('legacy','codex','pi','request','旧请求','保留正文','legacy-key','legacy-hash',1,999999,1)`).run();
  legacy.close();

  let migrated, readOnly;
  try {
    migrated = new Channel(root, { clock: () => 1000000, policy });
    assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, 6);
    assert.equal(migrated.get('legacy').body, '保留正文');
    assert.equal(migrated.get('legacy').broadcast_id, null);
    assert.match(migrated.get('legacy').task_id, /^task_[a-f0-9]{32}$/);
    assert.equal(migrated.status().members.some(member => member.role === 'leader'), true);
    const leaderOwner = migrated.connect({ provider: 'codex', role: 'leader', sessionId: 'legacy:codex', sessionName: 'Legacy leader' }).owner;
    const piMember = migrated.status().members.find(member => member.provider === 'pi');
    const retried = migrated.send(leaderOwner, { toSession: piMember.id, kind: 'request', key: 'legacy-key',
      subject: '旧请求', body: '保留正文' });
    assert.equal(retried.id, 'legacy');
    assert.equal(retried.duplicate, true);
    readOnly = new Channel(root, { readOnly: true, policy });
    assert.equal(readOnly.messages()[0].id, 'legacy');
    assert.throws(() => readOnly.connect({ agent: 'codex', sessionId: 'x', sessionName: 'x' }));
  } finally {
    readOnly?.close();
    migrated?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('并发打开 v2 数据库只执行一次迁移并保留广播回执与幂等性', { timeout: 20000 }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'caoxiu-channel-v2-test-')));
  const path = join(root, '.agent-channel', 'channel.sqlite');
  mkdirSync(join(root, '.agent-channel'), { recursive: true });
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE broadcasts (
      id TEXT PRIMARY KEY, sender TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
      idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL,
      UNIQUE(sender,idempotency_key)
    );
    CREATE TABLE endpoints (
      agent TEXT PRIMARY KEY, owner TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL,
      session_name TEXT NOT NULL, heartbeat_at INTEGER NOT NULL, released INTEGER NOT NULL DEFAULT 0, model TEXT
    );
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, kind TEXT NOT NULL,
      subject TEXT NOT NULL, body TEXT NOT NULL, idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
      reply_to TEXT REFERENCES messages(id), outcome TEXT, broadcast_id TEXT REFERENCES broadcasts(id),
      sender_session_id TEXT, recipient_session_id TEXT, status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      available_at INTEGER NOT NULL, lease_owner TEXT, lease_token TEXT, lease_until INTEGER,
      handling_deadline INTEGER, acked_at INTEGER, last_error TEXT, UNIQUE(sender,idempotency_key)
    );
    CREATE UNIQUE INDEX one_reply ON messages(reply_to) WHERE kind='reply';
    CREATE INDEX inbox ON messages(recipient,status,available_at,created_at);
    CREATE INDEX broadcast_messages ON messages(broadcast_id,recipient);
    CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL,
      message_id TEXT, actor TEXT, detail TEXT NOT NULL);
    PRAGMA user_version=2;
  `);
  legacy.prepare('INSERT INTO meta VALUES (?,?)').run('root', root);
  legacy.prepare('INSERT INTO endpoints VALUES (?,?,?,?,?,?,?)').run('codex', 'old-codex-owner', 'codex-v2',
    'Legacy leader', 1, 1, 'openai/legacy');
  legacy.prepare('INSERT INTO endpoints VALUES (?,?,?,?,?,?,?)').run('pi', 'old-pi-owner', 'pi-v2',
    'Legacy Pi session', 1, 1, 'anthropic/legacy');
  legacy.prepare(`INSERT INTO broadcasts VALUES (?,?,?,?,?,?,?)`).run(
    'legacy-broadcast', 'codex', 'Migration notice', 'Retain this announcement', 'announce-v2', 'legacy-fingerprint', 2);
  legacy.prepare(`INSERT INTO messages
    (id,sender,recipient,kind,subject,body,idempotency_key,fingerprint,broadcast_id,sender_session_id,recipient_session_id,
     status,created_at,expires_at,available_at,acked_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'legacy-notice', 'codex', 'pi', 'notice', 'Migration notice', 'Retain this announcement',
    'broadcast:legacy-broadcast:pi-v2', 'legacy-notice-fingerprint', 'legacy-broadcast', 'codex-v2', 'pi-v2', 'acked', 2, 9999999, 2, 4);
  legacy.prepare(`INSERT INTO messages
    (id,sender,recipient,kind,subject,body,idempotency_key,fingerprint,sender_session_id,recipient_session_id,
     status,created_at,expires_at,available_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'legacy-request-v2', 'codex', 'pi', 'request', '旧任务', '保留请求正文', 'request-v2', 'legacy-request-fingerprint',
    'codex-v2', 'pi-v2', 'pending', 5, 9999999, 5);
  legacy.prepare(`INSERT INTO messages
    (id,sender,recipient,kind,subject,body,idempotency_key,fingerprint,reply_to,outcome,sender_session_id,recipient_session_id,
     status,created_at,expires_at,available_at,acked_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'legacy-reply-v2', 'pi', 'codex', 'reply', '旧任务', '已完成', 'reply:legacy-request-v2', 'legacy-reply-fingerprint',
    'legacy-request-v2', 'completed', 'pi-v2', 'codex-v2', 'acked', 6, 9999999, 6, 7);
  legacy.prepare('INSERT INTO events(at,type,message_id,actor,detail) VALUES (?,?,?,?,?)')
    .run(8, 'acked', 'legacy-notice', 'pi', '{}');
  legacy.close();
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const openScript = `import {Channel} from ${JSON.stringify(moduleUrl)};
    const c=new Channel(process.argv[1]);
    const version=c.db.prepare('PRAGMA user_version').get().user_version;
    const count=c.db.prepare('SELECT count(*) AS n FROM messages').get().n;
    c.close(); console.log(JSON.stringify({version,count}));`;
  const opened = await Promise.all(Array.from({ length: 4 }, () => run(process.execPath,
    ['--input-type=module', '-e', openScript, root])));
  assert.deepEqual(opened.map(item => JSON.parse(item.stdout)), Array.from({ length: 4 }, () => ({ version: 6, count: 3 })));

  const channel = new Channel(root);
  try {
    assert.equal(channel.db.prepare('PRAGMA foreign_key_check').all().length, 0);
    assert.equal(channel.getBroadcast('legacy-broadcast').deliveries.length, 1);
    assert.equal(channel.getBroadcast('legacy-broadcast').deliveries[0].read_at, null);
    assert.equal(channel.getBroadcast('legacy-broadcast').deliveries[0].acked_at, 4);
    const members = channel.status().members;
    const leader = members.find(member => member.role === 'leader');
    const worker = members.find(member => member.provider === 'pi');
    const owner = channel.connect({ provider: leader.provider, role: 'leader', sessionId: leader.session_id,
      sessionName: leader.session_name, model: leader.model }).owner;
    const retried = channel.send(owner, { toSession: worker.id, kind: 'request', key: 'request-v2',
      subject: '旧任务', body: '保留请求正文' });
    assert.equal(retried.id, 'legacy-request-v2');
    assert.equal(retried.duplicate, true);
    const broadcastRetry = channel.broadcast(owner, { key: 'announce-v2', subject: 'Migration notice', body: 'Retain this announcement' });
    assert.equal(broadcastRetry.id, 'legacy-broadcast');
    assert.equal(broadcastRetry.deliveries.length, 1);
    assert.equal(channel.get('legacy-reply-v2').task_id, channel.get('legacy-request-v2').task_id);
    assert.equal(channel.get('legacy-reply-v2').parent_message_id, 'legacy-request-v2');
    assert.equal(channel.events().some(event => event.type === 'acked' && event.actor === 'pi' && event.actor_member_id === null), true);
  } finally { channel.close(); }
});

test('同 provider 的 worker 收件箱隔离，provider 歧义拒绝并支持显式 leader 交接', t => {
  const f = fixture(t);
  const leader = f.channel.connect({ provider: 'codex', role: 'leader', sessionId: 'leader',
    sessionName: 'Leader', model: 'openai/leader' });
  const workerA = f.channel.connect({ provider: 'codex', role: 'worker', sessionId: 'worker-a',
    sessionName: 'Worker A', model: 'anthropic/a' });
  const workerB = f.channel.connect({ provider: 'codex', role: 'worker', sessionId: 'worker-b',
    sessionName: 'Worker B', model: 'google/b' });
  assert.throws(() => f.channel.connect({ provider: 'codex', role: 'leader', sessionId: 'leader-2',
    sessionName: 'Second leader' }), code('LEADER_EXISTS'));
  assert.throws(() => f.channel.send(leader.owner, { ...input('ambiguous'), to: 'codex', body: 'ambiguous' }),
    code('AMBIGUOUS_RECIPIENT'));

  const root = f.channel.send(leader.owner, { toSession: workerA.memberId, kind: 'request', key: 'task-root',
    subject: '并行调查', body: '分析根因并汇报' });
  const child = f.channel.send(leader.owner, { toSession: workerB.memberId, kind: 'request', key: 'task-child',
    subject: '并行调查', body: '验证独立路径', parentMessageId: root.id });
  assert.equal(child.task_id, root.task_id);
  assert.equal(child.parent_message_id, root.id);
  assert.equal(f.channel.send(leader.owner, { toSession: workerB.memberId, kind: 'request', key: 'task-child',
    subject: '并行调查', body: '验证独立路径', parentMessageId: root.id }).duplicate, true);
  assert.throws(() => f.channel.send(leader.owner, { toSession: workerA.memberId, kind: 'request', key: 'task-root',
    subject: '并行调查', body: '分析根因并汇报', taskId: 'another-task' }), code('IDEMPOTENCY_CONFLICT'));

  const claimA = f.channel.receive(workerA.owner);
  const claimB = f.channel.receive(workerB.owner);
  assert.equal(claimB.id, child.id);
  const replyA = f.channel.reply(workerA.owner, claimA.id, claimA.lease_token, { body: 'A 已完成', outcome: 'completed' });
  const replyB = f.channel.reply(workerB.owner, claimB.id, claimB.lease_token, { body: 'B 已完成', outcome: 'completed' });
  assert.equal(replyA.task_id, root.task_id);
  assert.equal(replyB.task_id, root.task_id);
  assert.equal(replyA.sender_model, 'anthropic/a');
  assert.equal(replyB.sender_model, 'google/b');
  assert.notEqual(replyA.sender_member_id, replyB.sender_member_id);
  const leaderReplyA = f.channel.receive(leader.owner);
  assert.equal(leaderReplyA.kind, 'reply');
  f.channel.ack(leader.owner, leaderReplyA.id, leaderReplyA.lease_token);
  const leaderReplyB = f.channel.receive(leader.owner);
  assert.equal(leaderReplyB.kind, 'reply');
  f.channel.ack(leader.owner, leaderReplyB.id, leaderReplyB.lease_token);

  const promoted = f.channel.setRole(workerB.memberId, 'leader');
  assert.equal(promoted.role, 'leader');
  assert.equal(f.channel.status().members.find(member => member.id === leader.memberId).role, 'worker');
  assert.equal(f.channel.leader().id, workerB.memberId);
});

test('注销仅允许离线、无消息历史的非 leader，并保留注销审计事件', t => {
  const f = fixture(t);
  const leader = f.channel.registerSession({ provider: 'codex', role: 'leader', sessionId: 'leader', sessionName: 'Leader' });
  const worker = f.channel.registerSession({ provider: 'codex', role: 'worker', sessionId: 'worker', sessionName: 'Worker' });
  assert.throws(() => f.channel.unregisterSession(leader.memberId), code('LEADER_CANNOT_UNREGISTER'));
  const removed = f.channel.unregisterSession(worker.memberId);
  assert.equal(removed.unregistered, true);
  assert.equal(f.channel.status().members.some(member => member.id === worker.memberId), false);
  assert.equal(f.channel.events().some(event => event.type === 'session_unregistered' && event.detail.memberId === worker.memberId), true);
  assert.throws(() => f.channel.unregisterSession(worker.memberId), code('SESSION_NOT_FOUND'));
});

test('注销拒绝在线成员和已有收发消息历史的成员', t => {
  const f = fixture(t);
  const leader = f.channel.connect({ provider: 'codex', role: 'leader', sessionId: 'leader', sessionName: 'Leader' });
  const onlineWorker = f.channel.connect({ provider: 'codex', role: 'worker', sessionId: 'online-worker', sessionName: 'Online Worker' });
  assert.throws(() => f.channel.unregisterSession(onlineWorker.memberId), code('SESSION_ONLINE'));
  const worker = f.channel.registerSession({ provider: 'codex', role: 'worker', sessionId: 'worker', sessionName: 'Worker' });
  f.channel.send(leader.owner, { toSession: worker.memberId, kind: 'notice', key: 'notice-1', subject: '状态', body: '已登记' });
  assert.throws(() => f.channel.unregisterSession(worker.memberId), code('SESSION_HAS_HISTORY'));
  assert.equal(f.channel.status().members.some(member => member.id === worker.memberId), true);
});

test('租约过期重投，过期 token 无法确认', t => {
  const f = fixture(t);
  const codex = f.connect(), pi = f.connect('pi');
  f.channel.send(codex, input());
  const old = f.channel.receive(pi);
  f.advance(51);
  assert.throws(() => f.channel.ack(pi, old.id, old.lease_token), error => {
    assert.equal(error.code, 'LEASE_FENCED');
    assert.deepEqual(error.details.failureReasons, ['lease_expired']);
    assert.ok(error.details.message.leaseRemainingMs < 0);
    assert.ok(error.details.message.handlingRemainingMs > 0);
    return true;
  });
  assert.equal(f.channel.receive(pi), null);
  f.advance(5);
  const next = f.channel.receive(pi);
  assert.equal(next.id, old.id);
  assert.equal(next.attempts, 2);
  assert.notEqual(next.lease_token, old.lease_token);
  assert.throws(() => f.channel.reply(pi, old.id, old.lease_token,
    { body: '旧结果', outcome: 'completed' }), code('LEASE_FENCED'));
});

test('心跳存活不能被抢占，同一 session 重连隔离旧消费者', t => {
  const f = fixture(t);
  const codex = f.connect(), oldPi = f.connect('pi');
  assert.throws(() => f.connect('pi', 'pi'), code('ENDPOINT_BUSY'));
  f.channel.send(codex, input());
  const old = f.channel.receive(oldPi);
  f.advance(101);
  const newPi = f.connect('pi', 'pi');
  assert.throws(() => f.channel.heartbeat(oldPi), code('OWNER_FENCED'));
  assert.throws(() => f.channel.ack(oldPi, old.id, old.lease_token), code('OWNER_FENCED'));
  assert.equal(f.channel.receive(newPi), null);
  f.advance(5);
  assert.equal(f.channel.receive(newPi).attempts, 2);
});

test('有限重试、退避和异常队列；只读状态不改变消息', t => {
  const f = fixture(t, { maxAttempts: 2 });
  const codex = f.connect(), pi = f.connect('pi');
  const sent = f.channel.send(codex, input());
  let claimed = f.channel.receive(pi);
  f.channel.nack(pi, claimed.id, claimed.lease_token, '模拟失败');
  assert.equal(f.channel.receive(pi), null);
  f.advance(5);
  claimed = f.channel.receive(pi);
  f.channel.nack(pi, claimed.id, claimed.lease_token, '再次失败');
  assert.equal(f.channel.get(sent.id).status, 'dead');
  const before = f.channel.events();
  f.channel.status(); f.channel.inbox('pi');
  assert.deepEqual(f.channel.events(), before);
  assert.equal(f.channel.receive(pi), null);
});

test('续租有总处理时间上限，消息具有过期时间', t => {
  const f = fixture(t, { maxHandlingMs: 100, messageTtlMs: 140 });
  const codex = f.connect(), pi = f.connect('pi');
  f.channel.send(codex, input());
  const item = f.channel.receive(pi);
  f.advance(40); f.channel.renew(pi, item.id, item.lease_token);
  f.advance(40);
  assert.equal(f.channel.renew(pi, item.id, item.lease_token).leaseUntil, 1000100);
  f.advance(21);
  assert.throws(() => f.channel.renew(pi, item.id, item.lease_token), code('LEASE_FENCED'));
  f.advance(40);
  f.channel.receive(pi);
  assert.equal(f.channel.get(item.id).status, 'dead');
  assert.equal(f.channel.get(item.id).last_error, 'MESSAGE_EXPIRED');
});

test('边界检查：消息大小、队列上限、双端身份', t => {
  const f = fixture(t, { maxBodyBytes: 12, maxPending: 1 });
  const codex = f.connect();
  f.connect('pi');
  assert.throws(() => f.channel.send(codex, { ...input(), body: '中文中文中' }), code('BODY_TOO_LARGE'));
  assert.throws(() => f.channel.send(codex, { ...input(), to: 'codex', body: 'ok' }), code('INVALID_INPUT'));
  f.channel.send(codex, { ...input(), body: 'ok' });
  assert.throws(() => f.channel.send(codex, { ...input('task-2'), body: 'ok' }), code('QUEUE_FULL'));
});

test('满队列仍可原子完成请求并换入回复；非法配置在打开数据库前失败', t => {
  const f = fixture(t, { maxPending: 1 });
  const codex = f.connect(), pi = f.connect('pi');
  f.channel.send(codex, input());
  const item = f.channel.receive(pi);
  const reply = f.channel.reply(pi, item.id, item.lease_token, { body: '完成', outcome: 'completed' });
  assert.equal(reply.kind, 'reply');
  assert.throws(() => new Channel(f.root, { policy: { ...POLICY, leaseMs: -1 } }), code('INVALID_CONFIG'));
});

test('回复写入失败时原请求的确认一同回滚', t => {
  const f = fixture(t);
  const codex = f.connect(), pi = f.connect('pi');
  f.channel.send(codex, input());
  const item = f.channel.receive(pi);
  f.channel.db.exec("CREATE TRIGGER reject_reply BEFORE INSERT ON messages WHEN NEW.kind='reply' BEGIN SELECT RAISE(ABORT,'reply rejected'); END;");
  assert.throws(() => f.channel.reply(pi, item.id, item.lease_token,
    { body: '回复', outcome: 'completed' }), /reply rejected/);
  assert.equal(f.channel.get(item.id).status, 'inflight');
  assert.equal(f.channel.inbox('codex').length, 0);
});

test('8 个真实 Node 进程同时发送同一幂等消息，仅生成一条', { timeout: 15000 }, async t => {
  const f = fixture(t);
  const owner = f.connect();
  f.connect('pi');
  const script = `import {Channel} from ${JSON.stringify(moduleUrl)};
    const c=new Channel(process.argv[1],{clock:()=>1000000});
    console.log(JSON.stringify(c.send(process.argv[2],JSON.parse(process.argv[3])))); c.close();`;
  const results = await Promise.all(Array.from({ length: 8 }, () => run(process.execPath,
    ['--input-type=module', '-e', script, f.root, owner, JSON.stringify(input())])));
  assert.equal(new Set(results.map(r => JSON.parse(r.stdout).id)).size, 1);
  assert.equal(f.channel.inbox('pi').length, 1);
});

test('8 个真实 Node 进程竞争领取，同一消息仅被一个进程领取', { timeout: 15000 }, async t => {
  const f = fixture(t);
  const codex = f.connect(), pi = f.connect('pi');
  f.channel.send(codex, input());
  const script = `import {Channel} from ${JSON.stringify(moduleUrl)};
    const c=new Channel(process.argv[1],{clock:()=>1000000}); console.log(JSON.stringify(c.receive(process.argv[2]))); c.close();`;
  const results = await Promise.all(Array.from({ length: 8 }, () => run(process.execPath,
    ['--input-type=module', '-e', script, f.root, pi])));
  assert.equal(results.map(r => JSON.parse(r.stdout)).filter(Boolean).length, 1);
});

test('Pi 与 Codex 跨进程竞争同一 leader 槽位，显式交接后按新角色路由', { timeout: 15000 }, async t => {
  const f = fixture(t);
  const script = `import {Channel} from ${JSON.stringify(moduleUrl)};
    const c = new Channel(process.argv[1], {clock: () => 1000000});
    const provider = process.argv[2];
    try {
      const { memberId, owner } = c.connect({provider, role: 'leader', sessionId: provider, sessionName: provider});
      console.log(JSON.stringify({provider, memberId, owner}));
    } catch (error) {
      if (error.code !== 'LEADER_EXISTS') throw error;
      console.log(JSON.stringify({provider, error: error.code}));
    } finally { c.close(); }`;
  const contenders = await Promise.all(['pi', 'codex'].map(provider => run(process.execPath,
    ['--input-type=module', '-e', script, f.root, provider]).then(result => JSON.parse(result.stdout))));
  const leader = contenders.find(result => result.owner);
  const rejected = contenders.find(result => result.error === 'LEADER_EXISTS');
  assert.ok(leader && rejected);
  assert.deepEqual(f.channel.status().members.map(member => [member.id, member.role]), [[leader.memberId, 'leader']]);

  const { provider } = rejected;
  const successor = f.channel.connect({ provider, role: 'worker', sessionId: provider, sessionName: provider });
  f.channel.setRole(successor.memberId, 'leader');
  const message = f.channel.send(leader.owner, { toRole: 'leader', kind: 'request', key: 'handover',
    subject: 'Leader 交接', body: '交接后交付给新 leader' });
  assert.equal(f.channel.receive(successor.owner)?.id, message.id);
});

test('真实进程异常退出：已提交领取恢复重投，未提交写入回滚', { timeout: 15000 }, async t => {
  const f = fixture(t, {}, true);
  const codex = f.connect(), pi = f.connect('pi');
  const item = f.channel.send(codex, input());
  const script = `import {Channel} from ${JSON.stringify(moduleUrl)};
    const c=new Channel(process.argv[1],{policy:{...JSON.parse(process.argv[3]),leaseMs:100}});
    c.receive(process.argv[2]); c.db.exec('BEGIN IMMEDIATE');
    c.db.prepare('INSERT INTO events(at,type,detail) VALUES (0,?,?)').run('uncommitted','{}');
    process.exit(17);`;
  await assert.rejects(run(process.execPath, ['--input-type=module', '-e', script, f.root, pi,
    JSON.stringify(f.policy)]), error => error.code === 17);
  const actual = f.channel.get(item.id);
  assert.equal(actual.status, 'inflight');
  assert.equal(f.channel.events().some(e => e.type === 'uncommitted'), false);
  await delay(120);
  // 使用真实时钟重新打开消费者，验证磁盘上的租约到期后可恢复。
  const recovery = new Channel(f.root, { policy: f.policy });
  try {
    recovery.receive(pi);
    await delay(10);
    const redelivery = recovery.receive(pi);
    assert.equal(redelivery.id, item.id);
    assert.equal(redelivery.attempts, 2);
  } finally { recovery.close(); }
});


test('请求不能单独确认，旧租约不能为异常已确认请求创建首个回复', t => {
  const f = fixture(t);
  const codex = f.connect(), pi = f.connect('pi');
  const item = f.channel.send(codex, input());
  const claim = f.channel.receive(pi);
  assert.throws(() => f.channel.ack(pi, claim.id, claim.lease_token), code('REPLY_REQUIRED'));
  assert.equal(f.channel.get(item.id).status, 'inflight');
  // 模拟旧版本已错误确认的遗留状态。
  f.channel.db.prepare("UPDATE messages SET status='acked' WHERE id=?").run(item.id);
  f.advance(51);
  assert.throws(() => f.channel.reply(pi, claim.id, claim.lease_token,
    { body: '迟到结果', outcome: 'completed' }), code('REPLY_MISSING'));
  assert.equal(f.channel.inbox('codex').length, 0);
});

test('普通消息不能占用关联回复的保留幂等键', t => {
  const f = fixture(t);
  const codex = f.connect(), pi = f.connect('pi');
  const item = f.channel.send(codex, input());
  const claim = f.channel.receive(pi);
  assert.throws(() => f.channel.send(pi, { to: 'codex', kind: 'notice', key: `reply:${item.id}`,
    subject: '占用', body: '占用' }), code('RESERVED_KEY'));
  assert.equal(f.channel.reply(pi, item.id, claim.lease_token,
    { body: '完成', outcome: 'completed' }).reply_to, item.id);
});

test('CLI 配置损坏时返回结构化错误', async t => {
  const root = mkdtempSync(join(tmpdir(), 'caoxiu-cli-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'tools', 'agent-channel');
  mkdirSync(dir, { recursive: true });
  for (const file of ['src/core/channel.mjs', 'src/core/tasks.mjs', 'bin/agent-channel.mjs', 'cli.mjs']) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    copyFileSync(new URL(`../../${file}`, import.meta.url), join(dir, file));
  }
  writeFileSync(join(dir, 'src/core/defaults.json'), '{');
  await assert.rejects(run(process.execPath, [join(dir, 'cli.mjs'), 'status']), error => {
    const result = JSON.parse(error.stderr);
    return error.code === 1 && result.ok === false && result.error.code === 'CHANNEL_FAILURE';
  });
});


test('已完成回复在租约过期后仅允许同内容幂等重试', t => {
  const f = fixture(t);
  const codex = f.connect(), pi = f.connect('pi');
  const item = f.channel.send(codex, input());
  const claim = f.channel.receive(pi);
  const payload = { body: '完成', outcome: 'completed' };
  const reply = f.channel.reply(pi, claim.id, claim.lease_token, payload);
  f.advance(51);
  assert.equal(f.channel.reply(pi, item.id, claim.lease_token, payload).id, reply.id);
  assert.throws(() => f.channel.reply(pi, item.id, claim.lease_token,
    { ...payload, body: '修改结果' }), code('IDEMPOTENCY_CONFLICT'));
  assert.throws(() => f.channel.reply(pi, item.id, '错误租约', payload), code('LEASE_FENCED'));
  assert.equal(f.channel.inbox('codex').length, 1);
});
