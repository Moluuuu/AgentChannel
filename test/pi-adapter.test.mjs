import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Channel, POLICY } from '../channel.mjs';
import { installPiAdapter } from '../pi-adapter.mjs';

const Type = { Object: value => value, String: () => ({}), Literal: value => value, Union: value => value, Optional: value => value };
function fixture(t, { withCodex = true } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'agent-channel-pi-test-'));
  const projectRoot = join(base, 'project');
  const otherRoot = join(base, 'other-project');
  mkdirSync(projectRoot);
  mkdirSync(otherRoot);
  let now = Date.now();
  const open = root => new Channel(root, { clock: () => now, policy: { ...POLICY, retryBaseMs: 0 } });
  const channel = open(projectRoot);
  const codex = withCodex ? channel.connect({ provider: 'codex', role: 'leader', sessionId: 'test-codex',
    sessionName: 'Leader', model: 'openai/gpt-test' }).owner : null;
  const sessions = [];
  const newPi = id => {
    const session = piSession(projectRoot, id, open);
    sessions.push(session);
    return session;
  };
  t.after(() => {
    for (const session of sessions) session.adapter.stop();
    channel.close();
    rmSync(base, { recursive: true, force: true });
  });
  const main = newPi('test-pi');
  return { ...main, channel, codex, projectRoot, otherRoot,
    newPi, advance: ms => { now += ms; } };
}

function piSession(projectRoot, sessionId, open) {
  const events = new Map(), tools = new Map(), commands = new Map();
  const notifications = [], injected = [], entries = [], statuses = [], confirmations = [];
  let idle = true, trusted = true, sessionName, cwd = projectRoot;
  let confirmed = true, activeTimer;
  const pi = {
    on: (name, fn) => events.set(name, fn),
    registerTool: tool => tools.set(tool.name, tool),
    registerCommand: (name, command) => commands.set(name, command),
    appendEntry: (...value) => entries.push(value),
    sendMessage: (...value) => injected.push(value),
  };
  const ctx = {
    sessionManager: {
      getSessionId: () => sessionId, getSessionName: () => sessionName, getCwd: () => cwd,
    },
    model: { provider: 'anthropic', id: 'claude-test' },
    isProjectTrusted: () => trusted, isIdle: () => idle, hasPendingMessages: () => false,
    ui: {
      notify: (...value) => notifications.push(value),
      setStatus: (...value) => statuses.push(value),
      confirm: async (...value) => { confirmations.push(value); return typeof confirmed === 'function' ? confirmed() : confirmed; },
    },
  };
  const adapter = installPiAdapter(pi, Type, { open,
    setTimer: fn => { activeTimer = fn; return { unref() {} }; },
    clearTimer: () => { activeTimer = undefined; },
  });
  return {
    pi, tools, commands, notifications, injected, entries, statuses, confirmations, adapter, ctx,
    start: () => events.get('session_start')({ reason: 'reload' }, ctx),
    shutdown: () => events.get('session_shutdown')({ reason: 'reload' }, ctx),
    command: args => commands.get('channel').handler(args, ctx),
    connect: role => commands.get('channel').handler(`connect ${role}`, ctx),
    tick: () => activeTimer?.(),
    setIdle: value => { idle = value; },
    setTrusted: value => { trusted = value; },
    setName: value => { sessionName = value; },
    setCwd: value => { cwd = value; },
    setConfirmed: value => { confirmed = value; },
  };
}
const request = key => ({ to: 'pi', kind: 'request', key, subject: '测试请求', body: '只读检查并报告' });
const lastNotification = f => f.notifications.at(-1)?.[0] ?? '';

test('扩展加载和 reload 不自动登记；显式 connect 确认当前项目后才开始收件', async t => {
  const f = fixture(t);
  f.start();
  assert.equal(f.commands.has('channel'), true);
  assert.equal(f.channel.status().members.some(member => member.provider === 'pi'), false);

  await f.command('status');
  const initialStatus = JSON.parse(lastNotification(f));
  assert.equal(initialStatus.connected, false);
  assert.equal(initialStatus.state, 'disconnected');
  assert.equal(initialStatus.sessionName, null);
  assert.equal(initialStatus.lastError, null);
  assert.equal(initialStatus.projectRoot, null);

  await f.connect('worker');
  assert.equal(f.channel.status().members.find(member => member.provider === 'pi').session_name, 'Pi test-pi');
  f.channel.send(f.codex, request('explicit-connect'));
  f.tick();
  assert.equal(f.confirmations.length, 1);
  assert.match(f.confirmations[0][1], /worker/);
  assert.ok(f.confirmations[0][1].includes(f.projectRoot));
  assert.equal(f.injected.length, 1);
  assert.equal(f.injected[0][0].customType, 'agent-channel-message');
  assert.match(f.injected[0][0].content, /不代表新增的人类授权/);
  assert.equal(f.injected[0][1].deliverAs, 'followUp');
  assert.equal(f.injected[0][1].triggerTurn, true);
});

test('当前项目未信任、项目选择不匹配和用户取消均不登记 Pi session', async t => {
  const f = fixture(t);
  f.start();
  f.setTrusted(false);
  await f.connect('worker');
  assert.equal(f.channel.status().members.some(member => member.provider === 'pi'), false);
  assert.match(lastNotification(f), /UNTRUSTED_PROJECT/);
  await f.command('status');
  assert.equal(JSON.parse(lastNotification(f)).state, 'error');

  f.setTrusted(true);
  f.setConfirmed(() => { f.setCwd(f.otherRoot); return true; });
  await f.connect('worker');
  assert.equal(f.channel.status().members.some(member => member.provider === 'pi'), false);
  assert.match(lastNotification(f), /PROJECT_MISMATCH/);

  f.setCwd(f.projectRoot);
  f.setConfirmed(false);
  await f.connect('worker');
  assert.equal(f.channel.status().members.some(member => member.provider === 'pi'), false);
  assert.match(lastNotification(f), /已取消连接/);
});

test('连接后消息可读、可回复；reload 会释放连接且不会自动重连', async t => {
  const f = fixture(t);
  f.start();
  f.setName('Review Worker');
  await f.connect('worker');
  f.channel.send(f.codex, request('reply-flow'));
  f.tick();
  const piMessageId = f.injected[0][0].details.id;

  const read = await f.tools.get('agent_channel_read').execute('read-1', { id: piMessageId });
  assert.ok(read.details.read_at);
  const replyTool = f.tools.get('agent_channel_reply');
  const params = { id: piMessageId, body: '已核查，证据见测试', outcome: 'completed' };
  const first = await replyTool.execute('reply-1', params);
  const second = await replyTool.execute('reply-2', params);
  assert.equal(first.details.id, second.details.id);
  assert.equal(f.channel.receive(f.codex).reply_to, piMessageId);
  assert.equal(f.channel.get(piMessageId).status, 'acked');

  f.shutdown();
  assert.equal(f.channel.status().members.find(member => member.provider === 'pi').released, 1);
  f.start();
  assert.equal(f.channel.status().members.find(member => member.provider === 'pi').released, 1);
  await f.command('status');
  assert.equal(JSON.parse(lastNotification(f)).connected, false);
});

test('Pi 忙时不插队；notice 需要已读和消费确认，request 不能用 ack 冒充结果', async t => {
  const f = fixture(t);
  f.start();
  f.setIdle(false);
  await f.connect('worker');
  const notice = f.channel.send(f.codex, { ...request('busy'), kind: 'notice' });
  f.tick();
  assert.equal(f.injected.length, 0);
  f.setIdle(true);
  f.tick();
  assert.equal(f.injected.length, 1);
  const noticeId = f.injected[0][0].details.id;
  await f.tools.get('agent_channel_read').execute('read-notice', { id: noticeId });
  await f.tools.get('agent_channel_ack').execute('ack-notice', { id: noticeId });
  assert.equal(f.channel.get(notice.id).status, 'acked');

  const requestMessage = f.channel.send(f.codex, request('inbound-request'));
  f.tick();
  const requestId = f.injected.at(-1)[0].details.id;
  await assert.rejects(f.tools.get('agent_channel_ack').execute('invalid-ack', { id: requestId }),
    error => error.code === 'REPLY_REQUIRED');
  assert.equal(f.channel.get(requestMessage.id).status, 'inflight');
  await f.tools.get('agent_channel_reply').execute('complete-request', {
    id: requestId, body: '完成只读检查', outcome: 'completed',
  });
});

test('发送注入失败后可重试；手动 disconnect 释放端点，重新 connect 后继续处理', async t => {
  const f = fixture(t);
  f.start();
  await f.connect('worker');
  const sent = f.channel.send(f.codex, request('retry'));
  const originalSend = f.pi.sendMessage;
  f.pi.sendMessage = () => { throw new Error('模拟注入失败'); };
  f.tick();
  assert.equal(f.channel.get(sent.id).status, 'pending');
  assert.equal(f.channel.get(sent.id).last_error, 'PI_INJECTION_FAILED');
  assert.ok(f.entries.some(entry => entry[0] === 'agent-channel-error'));

  await f.command('disconnect');
  assert.equal(f.channel.status().members.find(member => member.provider === 'pi').released, 1);
  f.start();
  f.pi.sendMessage = originalSend;
  await f.connect('worker');
  assert.equal(f.injected.length, 1);
  assert.equal(f.channel.get(sent.id).attempts, 2);
  const messageId = f.injected[0][0].details.id;
  await f.tools.get('agent_channel_reply').execute('retry-reply', {
    id: messageId, body: '恢复后完成', outcome: 'completed',
  });
});

test('Pi 租约到期后保留连接，等当前轮次空闲再重新领取', async t => {
  const f = fixture(t);
  f.start();
  await f.connect('worker');
  const sent = f.channel.send(f.codex, request('lease-expired'));
  f.tick();
  const firstLease = f.channel.get(sent.id).lease_token;
  f.setIdle(false);
  f.advance(POLICY.leaseMs);
  f.tick();
  await f.command('status');
  const status = JSON.parse(lastNotification(f));
  assert.equal(status.connected, true);
  assert.equal(status.currentMessageId, null);
  assert.equal(status.lastError.code, 'LEASE_FENCED');
  f.tick();
  assert.equal(f.injected.length, 1);
  f.setIdle(true);
  f.tick();
  assert.equal(f.injected.at(-1)[0].details.id, sent.id);
  assert.equal(f.channel.get(sent.id).attempts, 2);
  assert.notEqual(f.channel.get(sent.id).lease_token, firstLease);
  const { details: reply } = await f.tools.get('agent_channel_reply').execute('after-retry', {
    id: sent.id, body: '重新领取后处理完成', outcome: 'completed',
  });
  assert.equal(reply.reply_to, sent.id);
});

test('Pi 可主动发请求、发布公告并上报当前模型', async t => {
  const f = fixture(t);
  f.start();
  await f.connect('worker');
  assert.equal(f.channel.status().members.find(member => member.provider === 'pi').model, 'anthropic/claude-test');

  const outbound = await f.tools.get('agent_channel_send').execute('send-1', {
    kind: 'request', key: 'pi-request', subject: '需要协作', body: '请检查实现',
  });
  assert.equal(outbound.details.recipient, 'codex');
  const claimed = f.channel.receive(f.codex);
  assert.equal(claimed.id, outbound.details.id);
  f.channel.reply(f.codex, claimed.id, claimed.lease_token, { outcome: 'completed', body: '已处理' });
  f.tick();
  const response = f.injected.at(-1)[0].details;
  assert.equal(response.replyTo, claimed.id);
  await f.tools.get('agent_channel_ack').execute('ack-leader-reply', { id: response.id });
  assert.equal(f.channel.get(response.id).status, 'acked');

  const announcement = await f.tools.get('agent_channel_broadcast').execute('post-1', {
    key: 'pi-announcement-1', subject: '项目状态', body: 'Pi 已完成只读复核',
  });
  assert.equal(announcement.details.deliveries[0].recipient, 'codex');
  const received = f.channel.receive(f.codex);
  assert.equal(received.broadcast_id, announcement.details.id);
  f.channel.ack(f.codex, received.id, received.lease_token);
  assert.equal(f.channel.getBroadcast(announcement.details.id).deliveries[0].status, 'acked');
});

test('Pi leader 按成员 ID 派工，只有目标 Pi worker 收件，结果回到 leader', async t => {
  const leader = fixture(t, { withCodex: false });
  const worker = leader.newPi('test-worker');
  const other = leader.newPi('other-worker');
  await leader.connect('leader');
  await worker.connect('worker');
  await other.connect('worker');
  const { details: members } = await leader.tools.get('agent_channel_members').execute('list', {});
  const target = members.find(member => member.session_id === 'test-worker');
  const { details: sent } = await leader.tools.get('agent_channel_send').execute('dispatch', {
    kind: 'request', key: 'pi-to-pi', subject: '派工', body: '检查路径', toMemberId: target.id,
  });
  other.tick();
  assert.deepEqual(other.injected, []);
  worker.tick();
  assert.equal(worker.injected[0][0].details.id, sent.id);
  await worker.tools.get('agent_channel_read').execute('read', { id: sent.id });
  const { details: reply } = await worker.tools.get('agent_channel_reply').execute('reply', {
    id: sent.id, outcome: 'completed', body: '已检查',
  });
  leader.tick();
  assert.equal(leader.injected[0][0].details.replyTo, sent.id);
  await leader.tools.get('agent_channel_ack').execute('ack', { id: reply.id });
  assert.equal(leader.channel.get(reply.id).status, 'acked');
});
