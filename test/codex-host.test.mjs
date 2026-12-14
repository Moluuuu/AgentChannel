import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { PassThrough, Writable } from 'node:stream';
import { Channel } from '../channel.mjs';
import { ManagedCodex } from '../managed-codex.mjs';
import { CodexHost, CodexSupervisor, supervise } from '../codex-supervisor.mjs';
import { installPiAdapter } from '../pi-adapter.mjs';

const binary = process.env.AGENT_CHANNEL_TEST_CODEX_BIN;
const until = (events, name) => once(events, name, { signal: AbortSignal.timeout(8000) }).then(([item]) => item);

function fakeHost(t, { write, ...options } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-host-'));
  mkdirSync(join(root, '.agent-channel', 'codex-home'), { recursive: true });
  const child = Object.assign(new EventEmitter(), {
    pid: 42, exitCode: null, signalCode: null,
    stdin: new Writable({ write: write ?? ((_, __, done) => done()) }), stdout: new PassThrough(),
    kill: () => true,
  });
  t.after(() => {
    child.stdout.destroy();
    child.stdin.destroy();
    rmSync(root, { recursive: true, force: true });
  });
  return new CodexHost(root, 'fixture', { timeoutMs: 1000, closeTimeoutMs: 20, spawnFn: () => child, ...options });
}

test('初始化通知写失败时拒绝启动，同时拒绝并清理其他等待中的 RPC', async t => {
  const host = fakeHost(t, { write(bytes, _, done) {
    const frame = JSON.parse(bytes);
    if (frame.method === 'initialize') host.child.stdout.write(`${JSON.stringify({ id: frame.id, result: {} })}\n`);
    done(frame.method === 'initialized' ? Object.assign(new Error('broken pipe'), { code: 'EPIPE' }) : undefined);
  } });
  const pending = assert.rejects(host.read('test', true), { code: 'HOST_WRITE_FAILED' });
  await assert.rejects(host.init(), { code: 'HOST_WRITE_FAILED' });
  await pending;
  assert.equal(host.pending.size, 0);
});

test('stdout 断开即使没有子进程退出事件也立即拒绝待回执 RPC', async t => {
  const host = fakeHost(t);
  const pending = assert.rejects(host.read('test', true), { code: 'HOST_CLOSED' });
  host.child.stdout.end();
  await pending;
  assert.equal(host.pending.size, 0);
});

test('App Server 拒绝 RPC 时保留宿主返回的具体原因', async t => {
  let host;
  host = fakeHost(t, { write(bytes, _, done) {
    const frame = JSON.parse(bytes);
    queueMicrotask(() => host.child.stdout.write(`${JSON.stringify({
      id: frame.id, error: { code: -32600, message: 'thread already has an active writer' },
    })}\n`));
    done();
  } });
  await assert.rejects(host.read('thread', true), {
    code: 'HOST_REJECTED', message: /thread already has an active writer/,
  });
});

test('关闭有超时上限，kill 成功或 exit 事件都不能代替 close', async t => {
  const host = fakeHost(t);
  let kills = 0;
  host.child.kill = () => { kills++; host.child.emit('exit', null, 'SIGTERM'); return true; };
  const rpc = assert.rejects(host.read('test', true), { code: 'HOST_CLOSED' });
  await assert.rejects(host.close(), { code: 'HOST_CLOSE_UNCONFIRMED' });
  await rpc;
  assert.equal(kills, 1);
  host.child.emit('close');
  await host.close();
  assert.equal(kills, 1);
});

test('host 断线后 Supervisor 在 close 确认后退避重连并保留队列', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-reconnect-'));
  const channel = new Channel(root);
  const leader = channel.connect({ provider: 'pi', role: 'leader', sessionId: 'leader', sessionName: 'Leader' });
  const worker = channel.connect({ provider: 'codex', role: 'worker', sessionId: 'worker', sessionName: 'Worker' });
  const store = new ManagedCodex(channel);
  store.configure(worker.memberId, true);
  const message = channel.send(leader.owner, { toSession: worker.memberId, key: 'offline', kind: 'request', subject: 'Queued', body: 'Wait for host' });
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]);
  const created = [];
  try {
    const run = supervise(channel, process.execPath, signal, {
      tickMs: 1,
      hostFactory: () => {
        if (created.length) assert.equal(created.at(-1).closedConfirmed, true);
        const host = {
          init: async () => {
            created.push(host);
            if (created.length === 1) throw Object.assign(new Error('fixture disconnect'), { code: 'HOST_IO' });
            controller.abort();
          },
          close: async () => { host.closedConfirmed = true; },
        };
        return host;
      },
    });
    await run;
    assert.equal(created.length, 2);
    assert.equal(channel.get(message.id).status, 'pending');
    assert.equal(store.active(worker.memberId), undefined);
    assert.equal(store.controller(), undefined);
    assert.equal(store.status().members[0].last_error, null);
    assert.ok(channel.events(10).some(event => event.type === 'codex_host_disconnected'));
    assert.ok(channel.events(10).some(event => event.type === 'codex_host_ready'));
  } finally {
    channel.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('turn/start 回执丢失后重连从原 thread 历史恢复，不重复启动', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-start-recovery-'));
  const channel = new Channel(root);
  const leader = channel.connect({ provider: 'pi', role: 'leader', sessionId: 'leader', sessionName: 'Leader' });
  const worker = channel.connect({ provider: 'codex', role: 'worker', sessionId: 'worker', sessionName: 'Worker' });
  const store = new ManagedCodex(channel);
  store.configure(worker.memberId, true);
  const row = channel.send(leader.owner, { toSession: worker.memberId, key: 'lost-start-receipt',
    kind: 'request', subject: 'Recover', body: 'Do once' });
  const stop = AbortSignal.timeout(1000);
  const turns = [];
  let starts = 0;
  let hosts = 0;
  try {
    await supervise(channel, process.execPath, stop, { tickMs: 1, hostFactory: () => {
      hosts++;
      return {
        failure: null,
        init: async () => {},
        read: async (_id, includeTurns) => ({ id: worker.sessionId, cwd: root, status: { type: 'idle' }, turns: includeTurns ? turns : [] }),
        resume: async id => ({ thread: { id, cwd: root, status: { type: 'idle' } }, model: 'test-model' }),
        async start(_id, _cwd, _message, input) {
          starts++;
          const turn = { id: 'persisted-turn', status: 'completed', items: [
            { type: 'userMessage', content: [{ type: 'text', text: input }] },
            { type: 'agentMessage', phase: 'finalAnswer', text: '{"outcome":"completed","body":"Recovered without a duplicate."}' },
          ] };
          turns.push(turn);
          this.failure = Object.assign(new Error('start receipt lost'), { code: 'HOST_WRITE_FAILED' });
          throw this.failure;
        },
        completed: () => null,
        close: async () => {},
      };
    } });
    assert.equal(hosts, 2);
    assert.equal(starts, 1);
    assert.equal(store.active(worker.memberId), undefined);
    const reply = channel.receive(leader.owner);
    assert.equal(reply.reply_to, row.id);
    assert.equal(reply.body, 'Recovered without a duplicate.');
  } finally {
    channel.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Supervisor 遇到 close 未确认时保留控制锁，阻止新宿主重叠接管', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-close-lock-'));
  const channel = new Channel(root);
  const leader = channel.connect({ provider: 'pi', role: 'leader', sessionId: 'leader', sessionName: 'Leader' });
  const worker = channel.connect({ provider: 'codex', role: 'worker', sessionId: 'worker', sessionName: 'Worker' });
  const store = new ManagedCodex(channel);
  store.configure(worker.memberId, true);
  channel.send(leader.owner, { toSession: worker.memberId, key: 'queued', kind: 'request', subject: 'Queued', body: 'Wait' });
  const controller = new AbortController();
  try {
    const pending = supervise(channel, process.execPath, controller.signal, {
      tickMs: 1,
      hostFactory: () => ({
        init: async () => { controller.abort(); },
        close: async () => { throw Object.assign(new Error('fixture process still alive'), { code: 'HOST_CLOSE_UNCONFIRMED' }); },
      }),
    });
    await assert.rejects(pending, { code: 'HOST_CLOSE_UNCONFIRMED' });
    assert.throws(() => store.acquire(), { code: 'CONTROLLER_BUSY' });
  } finally {
    const current = store.controller();
    if (current) store.release(current.id);
    channel.close();
    rmSync(root, { recursive: true, force: true });
  }
});

function notifications(host) {
  const events = new EventEmitter();
  createInterface({ input: host.child.stdout }).on('line', line => {
    const frame = JSON.parse(line);
    if (frame.method === 'turn/completed') events.emit(frame.params.threadId, frame.params.turn);
  });
  return events;
}

async function connectPi(root) {
  const tools = new Map();
  const injected = [];
  let command;
  let adapterError;
  const pi = {
    registerTool: tool => tools.set(tool.name, tool),
    registerCommand: (_, value) => { command = value; },
    on() {},
    appendEntry: (_, error) => { adapterError = error; },
    sendMessage: message => injected.push(message),
  };
  const types = { Object: x => x, String: () => ({}), Array: x => [x], Integer: () => ({}),
    Literal: x => x, Union: x => x, Optional: x => x };
  const adapter = installPiAdapter(pi, types, { setTimer: () => null });
  await command.handler('connect worker', {
    sessionManager: { getCwd: () => root, getSessionId: () => 'pi-fixture-worker', getSessionName: () => 'Pi Worker' },
    isProjectTrusted: () => true, isIdle: () => true, hasPendingMessages: () => false,
    ui: { confirm: async () => true, notify() {}, setStatus() {} },
  });
  assert.equal(adapterError, undefined);
  return { adapter, injected, execute: async (name, params) => (await tools.get(`agent_channel_${name}`).execute(name, params)).details };
}

test('原生 App Server 纠偏与恢复、Codex 间投递及 Pi 双向收发', { skip: !binary }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-native-'));
  const home = join(root, '.agent-channel', 'codex-home');
  mkdirSync(home, { recursive: true });
  let hold = false;
  let completeWithReport = false;
  let firstRequest = false;
  const events = new EventEmitter();
  const model = createServer((req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/responses')) { res.writeHead(404).end(); return; }
    req.resume();
    if (hold) events.emit('held');
    else if (completeWithReport) {
      const item = { id: 'msg-fixture', type: 'message', role: 'assistant', status: 'completed', phase: 'final_answer',
        content: [{ type: 'output_text', text: '{"outcome":"completed","body":"Codex 已收件并返回结果"}', annotations: [] }] };
      const frames = [
        { type: 'response.output_item.done', item },
        { type: 'response.completed', response: { id: 'resp-fixture', status: 'completed' } },
      ];
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(''));
    }
    else {
      firstRequest = true;
      res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":{"message":"fixture","type":"invalid_request_error"}}');
    }
  });
  let host;
  let channel;
  let pi;
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    writeFileSync(join(home, 'config.toml'), `model = "fixture-model"\nmodel_provider = "fixture"\n\n` +
      `[model_providers.fixture]\nname = "Loopback fixture"\nbase_url = "http://127.0.0.1:${model.address().port}/v1"\n` +
      'wire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n');
    host = new CodexHost(root, binary, { timeoutMs: 5000 });
    await host.init();
    const { thread } = await host.rpc('thread/start', { cwd: root, approvalPolicy: 'never', sandbox: 'read-only' });
    const [prime] = await Promise.all([until(notifications(host), thread.id),
      host.start(thread.id, root, { kind: 'notice' }, 'Persist this temporary fixture thread.')]);
    assert.equal(prime.status, 'failed');
    assert.equal(firstRequest, true);
    await host.close();
    host = new CodexHost(root, binary, { timeoutMs: 5000 });
    await host.init();
    const found = await host.read(thread.id, false);
    assert.equal(found.id, thread.id);
    channel = new Channel(root);
    const leader = channel.connect({ provider: 'pi', role: 'leader', sessionId: 'local-leader', sessionName: 'Leader' });
    const worker = channel.registerSession({ provider: 'codex', role: 'worker', sessionId: thread.id, sessionName: 'Worker' });
    const store = new ManagedCodex(channel);
    store.configure(worker.memberId, true);
    const controllerId = store.acquire();
    const runner = new CodexSupervisor(channel, host, controllerId);
    const send = key => channel.send(leader.owner, { toSession: worker.memberId, key, kind: 'request', subject: key, body: 'Fixture task' });
    hold = true;
    const push = notifications(host);
    const original = send('Original');
    await Promise.all([runner.tick(), until(events, 'held')]);
    const turnId = store.active(worker.memberId).turn_id;
    const ordinary = send('Regular next');
    const correction = store.correct(leader.owner, { to: worker.memberId, turnId,
      key: 'Correction', subject: 'Correction', body: 'Fixture correction' });
    const [completed] = await Promise.all([until(push, thread.id), runner.tick()]);
    assert.equal(completed.id, turnId);
    assert.equal(completed.status, 'interrupted');
    const history = await host.read(thread.id, true);
    assert.equal(history.turns.find(item => item.id === turnId)?.status, 'interrupted');
    await runner.tick();
    const reply = channel.receive(leader.owner);
    assert.equal(reply.reply_to, original.id);
    assert.equal(reply.outcome, 'blocked');
    hold = false;
    const [corrected] = await Promise.all([until(push, thread.id), runner.tick()]);
    assert.equal(corrected.id, store.active(worker.memberId).turn_id);
    assert.equal(store.active(worker.memberId).message_id, correction.id);
    assert.equal(channel.get(ordinary.id).status, 'pending');
    await host.close();
    host = new CodexHost(root, binary, { timeoutMs: 5000 });
    await host.init();
    const recovered = new CodexSupervisor(channel, host, controllerId);
    await recovered.tick();
    channel.ack(leader.owner, reply.id, reply.lease_token);
    const correctionReply = channel.receive(leader.owner);
    assert.equal(correctionReply.reply_to, correction.id);
    assert.equal(correctionReply.outcome, 'failed'); // Loopback model returned HTTP 400.
    assert.equal(channel.get(correction.id).attempts, 1);
    assert.equal(channel.get(ordinary.id).status, 'pending');

    const pushAfterRecovery = notifications(host);
    const consume = async messageId => {
      const verifyDispatch = async () => {
        await recovered.tick();
        if (store.active(worker.memberId)?.message_id !== messageId) {
          const { status } = await host.read(thread.id, false);
          assert.fail(`${store.status().members[0].last_error} (${JSON.stringify(status)})`);
        }
      };
      const [turn] = await Promise.all([until(pushAfterRecovery, thread.id), verifyDispatch()]);
      await recovered.tick();
      return turn;
    };
    await consume(ordinary.id);
    assert.equal((await host.read(thread.id, false)).status.type, 'systemError');
    channel.setRole(worker.memberId, 'leader');
    const codex = channel.connect({ provider: 'codex', role: 'leader', sessionId: thread.id, sessionName: 'Leader' });
    pi = await connectPi(root);
    completeWithReport = true;

    const desktop = channel.connect({ provider: 'codex', role: 'worker', sessionId: 'codex-cli-fixture', sessionName: 'Codex CLI' });
    const codexRequest = channel.send(desktop.owner, { toSession: worker.memberId, kind: 'request',
      key: 'codex-to-codex', subject: 'Codex → Codex', body: '检查并回报' });
    assert.equal((await consume(codexRequest.id)).status, 'completed');
    const codexReply = channel.receive(desktop.owner);
    assert.equal(codexReply.reply_to, codexRequest.id);
    assert.equal(codexReply.outcome, 'completed');
    channel.markRead(desktop.owner, codexReply.id, codexReply.lease_token);
    assert.equal(channel.ack(desktop.owner, codexReply.id, codexReply.lease_token).status, 'acked');

    const outbound = await pi.execute('send', { kind: 'request', key: 'pi-request', subject: 'Pi → Codex', body: '检查并回报' });
    assert.equal((await consume(outbound.id)).status, 'completed');
    assert.equal(channel.get(outbound.id).status, 'acked');
    pi.adapter.tick();
    const recoveryReply = pi.injected.at(-1).details;
    assert.equal(recoveryReply.replyTo, outbound.id);
    assert.equal(channel.get(recoveryReply.id).outcome, 'completed');
    assert.equal(channel.get(recoveryReply.id).body, 'Codex 已收件并返回结果');
    await pi.execute('read', { id: recoveryReply.id });
    await pi.execute('ack', { id: recoveryReply.id });
    assert.ok(channel.get(recoveryReply.id).read_at);
    assert.equal(channel.get(recoveryReply.id).status, 'acked');

    const request = channel.send(codex.owner, { toSession: outbound.sender_member_id, kind: 'request',
      key: 'codex-request', subject: 'Codex → Pi', body: '检查并回报' });
    pi.adapter.tick();
    assert.equal(pi.injected.at(-1).details.id, request.id);
    await pi.execute('read', { id: request.id });
    const piReply = await pi.execute('reply', { id: request.id, outcome: 'completed', body: 'Pi 已收件并返回结果' });
    assert.equal(channel.get(request.id).status, 'acked');
    assert.equal((await consume(piReply.id)).status, 'completed');
    assert.ok(channel.get(piReply.id).read_at);
    assert.equal(channel.get(piReply.id).status, 'acked');
  } finally {
    try { await host?.close(); } finally {
      pi?.adapter.stop();
      channel?.close();
      model.closeAllConnections();
      if (model.listening) await new Promise(resolve => model.close(resolve));
      rmSync(root, { recursive: true, force: true });
    }
  }
});
