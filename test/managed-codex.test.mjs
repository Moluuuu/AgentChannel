import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Channel, POLICY } from '../channel.mjs';
import { ManagedCodex } from '../managed-codex.mjs';
import { CodexSupervisor } from '../codex-supervisor.mjs';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-managed-'));
  let now = 10_000;
  const channel = new Channel(root, { clock: () => now, policy: { ...POLICY, messageTtlMs: 20_000 } });
  t.after(() => { channel.close(); rmSync(root, { recursive: true, force: true }); });
  const leader = channel.connect({ provider: 'pi', role: 'leader', sessionId: 'leader-1', sessionName: 'Leader' });
  const worker = channel.connect({ provider: 'codex', role: 'worker', sessionId: 'worker-1', sessionName: 'Worker' });
  const store = new ManagedCodex(channel);
  const calls = [];
  const turns = [];
  const notifications = new Map();
  const thread = (id, include = false) => ({ id, cwd: root, status: { type: 'idle' }, turns: include ? turns : [] });
  const host = {
    read: async (id, include) => thread(id, include),
    resume: async id => ({ thread: thread(id), model: 'test-model' }),
    start: async (threadId, cwd, row, input) => {
      const turn = { id: `turn-${turns.length + 1}`, status: 'inProgress', items: [{ type: 'userMessage', content: [{ type: 'text', text: input }] }] };
      calls.push(['start', threadId, row.id]); turns.push(turn); return turn;
    },
    interrupt: async (threadId, turnId) => { calls.push(['interrupt', threadId, turnId]); },
    completed: (_, id) => notifications.get(id),
  };
  const controller = store.acquire();
  const runner = new CodexSupervisor(channel, host, controller);
  return { channel, leader, worker, store, host, calls, turns, controller, runner,
    advance: ms => { now += ms; },
    finish(status, { index = 0, notify = true } = {}) {
      const turn = turns[index];
      turn.status = status;
      if (status === 'completed') turn.items.push({ type: 'agentMessage', phase: 'finalAnswer', text: '{"outcome":"completed","body":"已验证"}' });
      if (notify) notifications.set(turn.id, turn);
    },
    send(key = 'original') { return channel.send(leader.owner, { toSession: worker.memberId, key, kind: 'request', subject: key, body: '执行' }); },
    correct(owner = leader.owner, turnId = 'turn-1') {
      return store.correct(owner, { to: worker.memberId, turnId, key: 'correction', subject: '纠偏', body: '调整方向' });
    },
  };
}

test('leader 的纠偏优先，但必须等同一个 turn 真正停止；两次回执独立记录', async t => {
  const f = setup(t);
  const original = f.send();
  await f.runner.tick();
  assert.deepEqual(f.calls, []);
  f.store.configure(f.worker.memberId, true);
  assert.throws(() => f.channel.receive(f.worker.owner), { code: 'MANAGED_RECEIVER' });
  await f.runner.tick();
  const queued = f.send('普通第二条');
  assert.throws(() => f.correct(f.worker.owner), { code: 'LEADER_REQUIRED' });
  assert.throws(() => f.correct(f.leader.owner, 'wrong-turn'), { code: 'STALE_TURN' });
  const correction = f.correct();
  assert.equal(f.correct().duplicate, true);
  await f.runner.tick();
  await f.runner.tick();
  assert.deepEqual(f.calls, [['start', f.worker.sessionId, original.id], ['interrupt', f.worker.sessionId, 'turn-1']]);
  assert.ok(f.store.status().interrupts[0].accepted_at);
  assert.equal(f.store.status().interrupts[0].stopped_at, null);
  assert.equal(f.channel.get(correction.id).status, 'pending');
  f.advance(100);
  f.finish('interrupted');
  await f.runner.tick();
  assert.ok(f.store.status().interrupts[0].stopped_at);
  assert.equal(f.store.status().interrupts[0].correction_started_at, null);
  f.advance(100);
  await f.runner.tick();
  assert.deepEqual(f.calls.at(-1), ['start', f.worker.sessionId, correction.id]);
  assert.equal(f.channel.get(queued.id).status, 'pending');
  assert.equal(f.channel.get(correction.id).task_id, original.task_id);
  const report = f.channel.receive(f.leader.owner);
  assert.equal(report.reply_to, original.id);
  assert.equal(report.outcome, 'blocked');
  assert.equal(f.channel.get(correction.id).recipient_model, 'test-model');
  assert.ok(f.store.status().interrupts[0].correction_started_at > f.store.status().interrupts[0].stopped_at);
});

test('中断回执丢失时重试同一 turn；只在宿主确认旧 turn 终态后执行纠偏', async t => {
  const f = setup(t);
  f.store.configure(f.worker.memberId, true);
  const original = f.send();
  await f.runner.tick();
  const correction = f.correct();
  let attempts = 0;
  f.host.interrupt = async (threadId, turnId) => {
    f.calls.push(['interrupt', threadId, turnId]);
    attempts++;
    if (attempts === 1) throw new Error('host rejected');
  };
  await f.runner.tick();
  assert.equal(f.store.status().interrupts[0].last_error, 'host rejected');
  assert.equal(f.store.status().interrupts[0].stopped_at, null);
  assert.equal(f.channel.get(correction.id).status, 'pending');
  f.advance(4999);
  await f.runner.tick();
  assert.equal(attempts, 1);
  f.advance(1);
  await f.runner.tick();
  assert.equal(attempts, 2);
  assert.deepEqual(f.calls.filter(call => call[0] === 'interrupt'), [
    ['interrupt', f.worker.sessionId, 'turn-1'],
    ['interrupt', f.worker.sessionId, 'turn-1'],
  ]);
  const acceptedAt = f.store.status().interrupts[0].accepted_at;
  assert.ok(acceptedAt);
  await f.runner.tick();
  assert.equal(attempts, 2);
  assert.equal(f.store.active(f.worker.memberId).turn_id, 'turn-1');
  f.finish('interrupted', { notify: false });
  f.advance(10_000);
  await f.runner.tick();
  assert.equal(f.store.status().interrupts[0].host_status, 'interrupted');
  assert.equal(f.channel.receive(f.leader.owner).reply_to, original.id);
  await f.runner.tick();
  assert.equal(f.calls.at(-1)[2], correction.id);
});

test('启动回执丢失时按同一 thread 内的精确输入恢复，不重跑或误认其他 turn', async t => {
  const f = setup(t);
  f.store.configure(f.worker.memberId, true);
  const row = f.send();
  const start = f.host.start;
  f.host.start = async (...args) => { await start(...args); throw new Error('lost'); };
  await f.runner.tick();
  assert.equal(f.store.active(f.worker.memberId).turn_id, null);
  f.finish('completed', { notify: false });
  assert.throws(() => f.store.acquire(), { code: 'CONTROLLER_BUSY' });
  assert.throws(() => f.store.releaseOrphan(f.controller), { code: 'CONTROLLER_BUSY' });
  assert.equal(f.store.release(f.controller), true);
  const restarted = new CodexSupervisor(f.channel, f.host, f.store.acquire());
  f.advance(30_000);
  await restarted.tick();
  await restarted.tick();
  assert.equal(f.calls.length, 1);
  assert.equal(f.channel.get(row.id).status, 'acked');
  assert.equal(f.channel.receive(f.leader.owner).outcome, 'completed');
});

test('启动无法核实时保留运行闸门，不能重跑、切回手动领取或抢占旧控制权', async t => {
  const f = setup(t);
  f.store.configure(f.worker.memberId, true);
  const row = f.send();
  assert.equal(f.store.reserve(f.controller, f.worker.memberId).id, row.id);
  f.send('排队');
  f.advance(30_000);
  await f.runner.tick();
  assert.match(f.store.status().members[0].last_error, /START_UNCERTAIN/);
  assert.equal(f.channel.get(row.id).status, 'inflight');
  assert.throws(() => f.store.configure(f.worker.memberId, false), { code: 'TURN_ACTIVE' });
  assert.deepEqual(f.calls, []);
  assert.throws(() => f.store.abandonUnknown(row.id), { code: 'CONTROLLER_BUSY' });
  f.store.release(f.controller);
  f.store.abandonUnknown(row.id);
  assert.equal(f.channel.receive(f.leader.owner).outcome, 'blocked');
});

test('同名项目外的宿主 thread 不启动', async t => {
  const f = setup(t);
  f.store.configure(f.worker.memberId, true);
  const row = f.send();
  f.host.read = async id => ({ id, cwd: tmpdir(), status: { type: 'idle' } });
  await f.runner.tick();
  assert.equal(f.channel.get(row.id).status, 'pending');
  assert.match(f.store.status().members[0].last_error, /HOST_PROJECT_MISMATCH/);
  assert.deepEqual(f.calls, []);
});
