import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { Channel, POLICY } from '../../src/core/channel.mjs';
import { installPiAdapter } from '../../src/adapters/pi/adapter.mjs';
import { createPiIndicator } from '../../src/adapters/pi/indicator.mjs';

const Type = { Object: value => value, String: () => ({}), Array: value => [value], Integer: () => ({}),
  Literal: value => value, Union: value => value, Optional: value => value };
function fixture(t, { withCodex = true } = {}) {
  const base = mkdtempSync(join(realpathSync(tmpdir()), 'agent-channel-pi-test-'));
  const projectRoot = join(base, 'project root');
  const otherRoot = join(base, 'other-project');
  mkdirSync(projectRoot);
  mkdirSync(otherRoot);
  let now = Date.now();
  const open = root => new Channel(root, { clock: () => now, policy: { ...POLICY, retryBaseMs: 0 } });
  const channel = open(projectRoot);
  const codex = withCodex ? channel.connect({ provider: 'codex', role: 'leader', sessionId: 'test-codex',
    sessionName: 'Leader', model: 'openai/gpt-test' }).owner : null;
  const sessions = [];
  const newPi = (id, cwd = projectRoot) => {
    const session = piSession(projectRoot, id, open, cwd);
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

function piSession(projectRoot, sessionId, open, initialCwd = projectRoot) {
  const events = new Map(), tools = new Map(), commands = new Map();
  const notifications = [], injected = [], entries = [], statuses = [], confirmations = [];
  let idle = true, trusted = true, sessionName, cwd = initialCwd;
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
      getSessionFile: () => join(dirname(projectRoot), `${sessionId}.jsonl`),
    },
    model: { provider: 'anthropic', id: 'claude-test' },
    isProjectTrusted: () => trusted, isIdle: () => idle, hasPendingMessages: () => false,
    ui: {
      notify: (...value) => notifications.push(value),
      setWidget: (...value) => statuses.push(value),
      confirm: async (...value) => { confirmations.push(value); return typeof confirmed === 'function' ? confirmed() : confirmed; },
    },
  };
  const adapter = installPiAdapter(pi, Type, { open,
    setTimer: fn => { activeTimer = fn; return { unref() {} }; },
    clearTimer: () => { activeTimer = undefined; },
  });
  return {
    pi, tools, commands, notifications, injected, entries, statuses, confirmations, adapter, ctx, events,
    start: () => events.get('session_start')({ reason: 'reload' }, ctx),
    shutdown: () => events.get('session_shutdown')({ reason: 'reload' }, ctx),
    command: args => commands.get('channel').handler(args, ctx),
    connect: (role = '', projectPath) => commands.get('channel').handler(
      `connect${role ? ` ${role}` : ''}${projectPath === undefined ? '' : ` --project "${projectPath}"`}`, ctx),
    connectArgs: args => commands.get('channel').handler(`connect ${args}`, ctx),
    tick: () => activeTimer?.(),
    setIdle: value => { idle = value; },
    setTrusted: value => { trusted = value; },
    setName: value => { sessionName = value; },
    setCwd: value => { cwd = value; },
    setConfirmed: value => { confirmed = value; },
  };
}
const request = key => ({ to: 'pi', kind: 'request', key, subject: '测试请求', body: '只读检查并报告' });
const emit = (f, name, event) => f.events.get(name)(event);
const startDelivery = f => emit(f, 'message_start', { message: f.injected.at(-1)[0] });
const normalEnd = f => emit(f, 'agent_end', { messages: [{ role: 'assistant', stopReason: 'stop' }] });
const checkReceipt = f => emit(f, 'agent_before_settle', {
  outcome: 'completed', entries: [], context: { canContinue: false, pendingMessages: [] },
});
const settle = (f, aborted = false) => emit(f, 'agent_settled', { aborted });
const call = async (f, name, params) => (await f.tools.get('agent_channel_' + name).execute(name, params)).details;
const lastNotification = f => f.notifications.at(-1)?.[0] ?? '';
const lastStatus = f => {
  const [, widget] = f.statuses.at(-1) ?? [];
  if (!widget) return null;
  return widget({}, {
    style: (text, style) => `<${style.fg}${style.bold ? ':bold' : ''}>${text}</${style.fg}>`,
  }).render(120)[0];
};

test('Zentui 的 AC 右对齐，保留模型、编辑内容和 Vim 模式', () => {
  const factoryKey = Symbol.for('pi-zentui.editor-factory');
  const mark = '\x1b[28m\x1b[28m';
  const model = `│ ${mark}gpt-6.2-sol  OpenAI  medium`;
  const draft = 'draft with medium';
  const original = Object.assign(() => ({ render: () => [draft, `${model}${' '.repeat(20)}NORMAL`] }), { [factoryKey]: true });
  let factory = original, widget, renderRequests = 0;
  const ui = {
    getEditorComponent: () => factory,
    setEditorComponent: next => { factory = next; },
    setWidget: (_key, next) => { widget = next; },
    theme: { style: (label, { bold }) => bold ? `\x1b[1m${label}\x1b[22m` : label },
  };
  const width = value => stripVTControlCharacters(value).length;
  const indicator = createPiIndicator(width);
  indicator.set(ui, { fg: 'accent', bold: true, detail: 'demo' });
  const editor = factory({ requestRender: () => renderRequests++ });
  const before = editor.render(80);
  assert.equal(widget, undefined);
  assert.equal(before[0], draft);
  assert.match(before[1], /medium {3,}NORMAL  \x1b\[1mAC\x1b\[22m · demo $/);
  assert.equal(width(before[1]), 80);
  const narrow = width(model) + width('  NORMAL  AC ');
  assert.match(editor.render(narrow)[1], /NORMAL  \x1b\[1mAC\x1b\[22m $/);
  indicator.set(ui, { fg: 'warning', text: 'wait' });
  assert.match(editor.render(80)[1], /medium {3,}NORMAL  AC · wait $/);
  assert.equal(renderRequests, 1);
  indicator.clear();
  assert.equal(factory, original);
});

test('主题状态小组件使用紧凑 AC 标记表达连接、处理和错误状态', async t => {
  const f = fixture(t);
  f.start();
  assert.equal(lastStatus(f), '<dim>AC</dim>');
  assert.deepEqual(f.statuses.at(-1)[2], { placement: 'belowEditor' });

  await f.connect('worker');
  assert.equal(lastStatus(f), '<accent:bold>AC</accent><text> · project root</text>');
  const sent = f.channel.send(f.codex, request('status-processing'));
  f.tick();
  assert.equal(lastStatus(f), `<accent:bold>AC · ${sent.id.slice(0, 8)}</accent>`);

  await f.tools.get('agent_channel_reply').execute('status-reply', {
    id: sent.id, outcome: 'completed', body: '完成',
  });
  assert.equal(lastStatus(f), '<accent:bold>AC</accent><text> · project root</text>');

  await f.command('disconnect');
  assert.equal(lastStatus(f), '<dim>AC · dis</dim>');
  await f.connectArgs('leader --project relative-path');
  assert.equal(lastStatus(f), '<error>AC</error>');
});

test('Pi 收到暂停时不打断用户转向的轮次，空闲后再交接',async t=>{
  const f=fixture(t);
  f.start();
  await f.connect('worker');
  const sent=f.channel.send(f.codex,request('pause-in-user-turn'));
  f.tick();
  f.setIdle(false);
  const abort=t.mock.fn();
  f.ctx.abort=abort;
  f.events.get('message_start')({message:f.injected[0][0]});
  f.events.get('message_start')({message:{role:'user'}});
  const task=f.channel.tasks.show(sent.task_id);
  f.channel.tasks.command(f.codex,{action:'pause',reason:'check',id:task.id,revision:task.revision,
    message:sent.id,attempt:task.attempt});
  f.tick();
  assert.equal(abort.mock.callCount(),0);
  assert.equal(f.events.get('tool_call')(),undefined);
  assert.equal(f.channel.tasks.show(task.id).state,'stopping');
  f.setIdle(true);
  f.tick();
  assert.equal(f.channel.tasks.show(task.id).state,'paused');
});

test('主题状态小组件区分等待重投、异常队列和租约过期', async t => {
  const f = fixture(t);
  f.start();
  await f.connect('worker');
  const sent = f.channel.send(f.codex, request('status-retry'));
  f.tick();
  f.setIdle(false);
  f.tick();
  f.setIdle(true);
  f.tick();
  assert.equal(lastStatus(f), '<warning>AC · wait</warning>');

  for (let attempt = 2; attempt <= POLICY.maxAttempts; attempt++) {
    f.tick();
    f.setIdle(false);
    f.tick();
    f.setIdle(true);
    f.tick();
  }
  assert.equal(f.channel.get(sent.id).status, 'dead');
  assert.equal(lastStatus(f), '<error:bold>AC · err</error>');

  const leaseCase = fixture(t);
  leaseCase.start();
  await leaseCase.connect('worker');
  leaseCase.channel.send(leaseCase.codex, request('status-expired'));
  leaseCase.tick();
  leaseCase.setIdle(false);
  leaseCase.advance(POLICY.leaseMs);
  leaseCase.tick();
  assert.equal(lastStatus(leaseCase), '<warning>AC · re</warning>');
});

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
  assert.equal(initialStatus.projectRootSource, null);

  await f.connect('worker');
  assert.equal(f.channel.status().members.find(member => member.provider === 'pi').session_name, 'Pi test-pi');
  f.channel.send(f.codex, request('explicit-connect'));
  f.tick();
  assert.equal(f.confirmations.length, 1);
  assert.match(f.confirmations[0][1], /worker/);
  assert.ok(f.confirmations[0][1].includes(f.projectRoot));
  await f.command('status');
  const connectedStatus = JSON.parse(lastNotification(f));
  assert.equal(connectedStatus.projectRootSource, 'cwd');
  assert.equal(connectedStatus.workspaceCwd, f.projectRoot);
  assert.equal(connectedStatus.connectedCwd, f.projectRoot);
  assert.equal(f.injected.length, 1);
  assert.equal(f.injected[0][0].customType, 'agent-channel-message');
  assert.match(f.injected[0][0].content, /不代表新增的人类授权/);
  assert.equal(f.injected[0][1].deliverAs, 'followUp');
  assert.equal(f.injected[0][1].triggerTurn, true);
});

test('不同工作目录的 Pi session 显式加入同一通信根并完成请求回复', async t => {
  const f = fixture(t);
  f.start();
  const worker = f.newPi('cross-directory-worker', f.otherRoot);
  worker.start();

  await worker.connectArgs(`--project "${f.projectRoot}"`);

  await worker.command('status');
  const status = JSON.parse(lastNotification(worker));
  assert.equal(status.state, 'connected');
  assert.equal(status.role, 'worker');
  assert.equal(status.projectRoot, f.projectRoot);
  assert.equal(status.projectRootSource, 'explicit');
  assert.equal(status.workspaceCwd, f.otherRoot);
  assert.equal(status.connectedCwd, f.otherRoot);
  assert.match(worker.confirmations[0][1], /项目来源：显式指定/);
  assert.match(worker.confirmations[0][1], new RegExp(`会话工作目录：${f.otherRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}（与通信项目不同）`));

  const sent = f.channel.send(f.codex, { ...request('cross-directory-roundtrip'), to: 'pi' });
  worker.tick();
  const delivered = worker.injected[0][0].details.id;
  assert.equal(delivered, sent.id);
  await worker.tools.get('agent_channel_reply').execute('reply-cross-directory', {
    id: sent.id, outcome: 'completed', body: '已从不同工作目录收到并回复',
  });
  const leader = f.channel.status().leader;
  const reply = f.channel.inbox(leader.id).find(item => item.reply_to === sent.id);
  assert.ok(reply);
  assert.equal(reply.reply_to, sent.id);
  assert.equal(reply.body, '已从不同工作目录收到并回复');
});

test('显式项目路径必须是已有绝对目录且失败时不创建队列', async t => {
  const f = fixture(t);
  f.start();

  await f.connect('worker', 'relative-project');
  assert.match(lastNotification(f), /INVALID_INPUT/);
  assert.equal(existsSync(join(f.otherRoot, '.agent-channel')), false);
  assert.equal(f.channel.status().members.some(member => member.provider === 'pi'), false);

  await f.connect('worker', join(f.otherRoot, 'missing project'));
  assert.match(lastNotification(f), /PROJECT_ROOT_NOT_FOUND/);
  assert.equal(existsSync(join(f.otherRoot, '.agent-channel')), false);
  assert.equal(f.channel.status().members.some(member => member.provider === 'pi'), false);
});

test('显式连接后工作目录变化会释放端点并报告 PROJECT_MISMATCH', async t => {
  const f = fixture(t);
  f.start();
  const worker = f.newPi('cwd-change-worker', f.otherRoot);
  worker.start();
  await worker.connect('worker', f.projectRoot);
  assert.equal(f.channel.status().members.find(member => member.session_id === 'cwd-change-worker').released, 0);

  worker.setCwd(f.projectRoot);
  worker.tick();
  await worker.command('status');
  const status = JSON.parse(lastNotification(worker));
  assert.equal(status.connected, false);
  assert.equal(status.lastError.code, 'PROJECT_MISMATCH');
  assert.equal(f.channel.status().members.find(member => member.session_id === 'cwd-change-worker').released, 1);
});

test('确认期间通信根目录消失时拒绝接入', async t => {
  const f = fixture(t);
  f.start();
  f.setConfirmed(() => {
    rmSync(f.otherRoot, { recursive: true, force: true });
    return true;
  });

  await f.connect('worker', f.otherRoot);

  assert.match(lastNotification(f), /PROJECT_MISMATCH/);
  assert.equal(existsSync(join(f.otherRoot, '.agent-channel')), false);
  assert.equal(f.channel.status().members.some(member => member.provider === 'pi'), false);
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

test('同一 Pi session 的 reload 会先释放端点，再按原绑定接回', async t => {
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
  const restored = f.newPi('test-pi');
  restored.start();
  await restored.command('status');
  assert.equal(JSON.parse(lastNotification(restored)).connected, true);
  assert.equal(restored.confirmations.length, 0);
  await restored.command('disconnect');
  const optedOut = f.newPi('test-pi');
  optedOut.start();
  await optedOut.command('status');
  assert.equal(JSON.parse(lastNotification(optedOut)).connected, false);
});

test('重复恢复同一 Pi session 会等待旧端点释放，不抢占仍在运行的消费者', async t => {
  const f = fixture(t);
  f.start();
  await f.connect('worker', f.projectRoot);
  const restored = f.newPi('test-pi');
  restored.start();
  await restored.command('status');
  const waiting = JSON.parse(lastNotification(restored));
  assert.equal(waiting.state, 'reconnecting');
  assert.equal(lastStatus(restored), '<warning>AC · wait!</warning>');
  assert.equal(waiting.projectRoot, f.projectRoot);
  await assert.rejects(restored.tools.get('agent_channel_members').execute(), { code: 'RECONNECTING' });
  f.tick();
  restored.tick();
  assert.equal(f.channel.events().filter(event => event.type === 'connected' && event.actor === 'pi').length, 1);
  f.shutdown();
  restored.tick();
  await restored.command('status');
  assert.equal(JSON.parse(lastNotification(restored)).connected, true);
});

test('Leader 请求正常断开时，Pi Worker 继续当前轮次和回执，保留下一条消息', async t => {
  const f = fixture(t, { withCodex: false });
  const worker = f.newPi('draining-worker');
  f.start();
  worker.start();
  await f.connect('leader');
  await worker.connect('worker');
  const roster = await f.tools.get('agent_channel_members').execute();
  const memberId = roster.details.find(row => row.session_id === 'draining-worker').id;
  const send = f.tools.get('agent_channel_send');
  const work = await send.execute('first', { ...request('first'), toMemberId: memberId });
  worker.tick();
  worker.setIdle(false);
  worker.tick();
  const next = await send.execute('next', { ...request('next'), toMemberId: memberId });
  const manage = f.tools.get('agent_channel_worker_connection');
  const report = await manage.execute('diagnose', { action: 'diagnose', memberId });
  const { connectionId, processState, busy, inflight } = report.details;
  assert.deepEqual({ processState, busy, inflight }, { processState: 'alive', busy: true, inflight: 1 });
  await assert.rejects(manage.execute('release', { action: 'release', memberId, connectionId, reason: 'active' }),
    { code: 'WORKER_EXIT_NOT_CONFIRMED' });
  const params = { action: 'request-disconnect', memberId, connectionId, reason: '轮次后让出连接' };
  await manage.execute('request', params);
  await manage.execute('retry', params);
  worker.tick();
  assert.equal(f.channel.get(work.details.id).status, 'inflight');
  const read = await worker.tools.get('agent_channel_read').execute('read', { id: work.details.id });
  assert.ok(read.details.read_at);
  const reply = await worker.tools.get('agent_channel_reply').execute('reply', {
    id: work.details.id, outcome: 'completed', body: '完成当前任务',
  });
  worker.tick();
  assert.equal(f.channel.status().members.find(row => row.id === memberId).released, 0);
  worker.setIdle(true);
  worker.tick();
  assert.equal(f.channel.status().members.find(row => row.id === memberId).released, 1);
  assert.equal(f.channel.get(work.details.id).status, 'acked');
  assert.equal(f.channel.get(reply.details.id).reply_to, work.details.id);
  assert.equal(f.channel.get(next.details.id).attempts, 0);
  assert.equal(f.channel.get(next.details.id).status, 'pending');
  const audit = f.channel.events().filter(event => event.type.startsWith('worker_disconnect'));
  assert.deepEqual(audit.map(event => event.type), ['worker_disconnected_gracefully', 'worker_disconnect_requested']);
  assert.notEqual(audit[0].actor_member_id, audit[1].actor_member_id);
  const restored = f.newPi('draining-worker');
  restored.start();
  assert.equal(restored.injected[0][0].details.id, next.details.id);
  await assert.rejects(manage.execute('stale', params), { code: 'WORKER_CONNECTION_CHANGED' });
});

test('自动恢复会阻止工作区漂移及重新登记已移除 Worker', async t => {
  const f = fixture(t);
  f.start();
  await f.connect('worker', f.projectRoot);
  f.shutdown();
  const moved = f.newPi('test-pi', f.otherRoot);
  moved.start();
  assert.match(lastNotification(moved), /PROJECT_MISMATCH/);
  const worker = f.channel.status().members.find(member => member.provider === 'pi');
  f.channel.unregisterSession(worker.id);
  const restored = f.newPi('test-pi');
  restored.start();
  assert.match(lastNotification(restored), /SESSION_NOT_FOUND/);
  assert.ok(f.channel.status().members.every(member => member.provider !== 'pi'));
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

test('Pi 轮次结束却没有交回结果时，不再续租占住收件箱', async t => {
  const f = fixture(t);
  await f.connect('worker');
  const sent = f.channel.send(f.codex, request('no-result'));
  f.tick();
  f.setIdle(false);
  f.tick();
  assert.equal(f.channel.get(sent.id).status, 'inflight');
  f.setIdle(true);
  f.tick();
  assert.equal(f.channel.get(sent.id).status, 'pending');
  assert.equal(f.channel.get(sent.id).last_error, 'PI_RUN_UNCONFIRMED');
  assert.equal(f.channel.receive(f.codex), null);
  f.tick();
  assert.equal(f.injected.at(-1)[0].details.id, sent.id);
  assert.equal(f.channel.get(sent.id).attempts, 2);
});

test('Antigravity 使用可解析的 bridge_call_tool 包装，丢参不猜测当前消息', async t => {
  const f = fixture(t);
  f.ctx.model = { provider: 'antigravity', id: 'gemini-test' };
  await f.connect();
  const { id } = f.channel.send(f.codex, { ...request('bridge'), kind: 'notice' });
  f.tick();
  startDelivery(f);
  const read = f.tools.get('agent_channel_read');
  const parseExample = content => {
    const envelope = JSON.parse(content.match(/直接使用 (.+?)。所有工具参数/)[1]);
    assert.equal(envelope.name, 'agent_channel_read');
    return JSON.parse(envelope.arguments_json);
  };
  const args = parseExample(f.injected[0][0].content);
  assert.deepEqual(args, { id });
  for (const name of ['read', 'reply', 'ack', 'send']) {
    assert.throws(() => f.tools.get('agent_channel_' + name).prepareArguments({}),
      { code: 'BRIDGE_ARGUMENTS_MISSING', message: /arguments_json/ });
  }
  await assert.rejects(call(f, 'read', read.prepareArguments({ id: 'wrong-message' })), { code: 'NOT_CURRENT' });
  assert.equal(f.channel.get(id).read_at, null);
  normalEnd(f);
  assert.deepEqual(parseExample(checkReceipt(f).entries[0].content), args);
  await call(f, 'read', read.prepareArguments(args));
  normalEnd(f);
  settle(f);
  assert.equal(f.channel.get(id).status, 'acked');
  assert.throws(() => read.prepareArguments({}), error => !error.message.includes(id));
});

test('普通 Pi 模型沿用直接参数和原始校验', async t => {
  const f = fixture(t);
  await f.connect();
  f.channel.send(f.codex, request('direct'));
  f.tick();
  assert.doesNotMatch(f.injected[0][0].content, /bridge_call_tool/);
  assert.deepEqual(f.tools.get('agent_channel_read').prepareArguments({}), {});
});

test('通知漏读只补一次提醒，同轮补读后正常结束只确认一次', async t => {
  const f = fixture(t);
  await f.connect();
  const { id } = f.channel.send(f.codex, { ...request('notice'), kind: 'notice' });
  f.tick();
  startDelivery(f);
  normalEnd(f);
  assert.equal(checkReceipt(f).continue, true);
  assert.equal(checkReceipt(f), undefined);
  await call(f, 'read', { id });
  normalEnd(f);
  assert.equal(f.channel.get(id).status, 'inflight');
  settle(f);
  f.tick();
  assert.equal(f.channel.get(id).status, 'acked');
  assert.equal(f.injected.length, 1);
  assert.equal(f.channel.events().filter(e => e.type === 'acked').length, 1);
});

test('中止、报错、用户插话和过期轮次都不能自动消费，重领需重新读取', async t => {
  const f = fixture(t);
  await f.connect();
  const { id } = f.channel.send(f.codex, { ...request('interrupted'), kind: 'notice' });
  f.tick();
  startDelivery(f);
  await call(f, 'read', { id });
  normalEnd(f);
  settle(f, true);
  for (const reason of ['error', 'user', 'previous']) {
    f.tick();
    f.tick();
    assert.equal(f.channel.get(id).status, 'inflight');
    assert.ok(!f.injected.at(-1)[0].content.includes('只读检查并报告'));
    startDelivery(f);
    if (reason !== 'previous') await call(f, 'read', { id });
    if (reason === 'user') emit(f, 'message_start', { message: { role: 'user' } });
    emit(f, 'agent_end', { messages: [{ role: 'assistant', stopReason: reason === 'error' ? 'error' : 'stop' }] });
    settle(f);
    assert.equal(f.channel.get(id).acked_at, null);
  }
  f.tick();
  f.tick();
  startDelivery(f);
  await call(f, 'read', { id });
  normalEnd(f);
  f.advance(POLICY.leaseMs);
  settle(f);
  assert.equal(f.channel.get(id).acked_at, null);
  assert.match(lastNotification(f), /LEASE_FENCED/);
});

test('请求已读后必须交回真实结果，提醒不重派，忽略提醒仍保留任务', async t => {
  const f = fixture(t);
  f.ctx.model = { provider: 'antigravity', id: 'gemini-test' };
  await f.connect();
  const { id } = f.channel.send(f.codex, request('report'));
  f.tick();
  startDelivery(f);
  await call(f, 'read', { id });
  normalEnd(f);
  const reminder = checkReceipt(f);
  assert.match(reminder.entries[0].content, /agent_channel_reply/);
  assert.doesNotMatch(reminder.entries[0].content, /agent_channel_read/);
  assert.equal(checkReceipt(f), undefined);
  settle(f);
  f.tick();
  assert.equal(f.channel.get(id).status, 'pending');
  f.tick();
  assert.equal(f.channel.get(id).attempts, 2);
  assert.ok(!f.injected.at(-1)[0].content.includes('只读检查并报告'));
  assert.equal(f.channel.receive(f.codex), null);
});

test('阻塞后重载并直接继续，补充汇报绑定原任务且不代替验收', async t => {
  const f = fixture(t);
  await f.connect();
  const { id, task_id } = f.channel.send(f.codex, request('resume'));
  f.tick();
  await call(f, 'reply', { id, outcome: 'blocked', body: '等待用户' });
  f.shutdown();
  f.start();
  const hint = emit(f, 'before_agent_start', { messageType: 'user' });
  assert.ok(hint.message.content.includes(id));
  emit(f, 'message_start', { message: { role: 'user' } });
  emit(f, 'tool_call', { toolName: 'write' });
  normalEnd(f);
  assert.equal(checkReceipt(f).continue, true);
  const params = { kind: 'notice', key: 'update', subject: '进展', body: '已继续', parentMessageId: id };
  await assert.rejects(call(f, 'send', { ...params, toMemberId: '0'.repeat(32) }), { code: 'TASK_CHANGED' });
  const notice = await call(f, 'send', params);
  assert.equal(notice.task_id, task_id);
  assert.equal(notice.parent_message_id, id);
  assert.equal(f.channel.tasks.show(task_id).state, 'blocked');
  settle(f);
  assert.equal(emit(f, 'before_agent_start', { messageType: 'user' }), undefined);
  await assert.rejects(call(f, 'send', params), { code: 'TASK_CHANGED' });
  assert.equal(f.channel.messages().filter(m => m.kind === 'notice').length, 1);
});

test('待验收任务不会接管无关对话，明确引用后手动通知也会停止提醒', async t => {
  const f = fixture(t);
  await f.connect();
  const { id, task_id } = f.channel.send(f.codex, request('review'));
  f.tick();
  await call(f, 'reply', { id, outcome: 'completed', body: '已提交' });
  const begin = prompt => emit(f, 'before_agent_start', { messageType: 'user', prompt });
  assert.equal(begin('无关问题'), undefined);
  assert.ok(begin('继续 ' + task_id).message.content.includes(id));
  await call(f, 'send', { kind: 'notice', key: 'manual', subject: '进展', body: '补充验证' });
  assert.equal(begin('继续 ' + task_id), undefined);
  assert.equal(f.channel.tasks.show(task_id).state, 'review');
});

test('Leader 终止后不能沿用之前的汇报上下文', async t => {
  const f = fixture(t);
  await f.connect();
  const { id, task_id } = f.channel.send(f.codex, request('cancel'));
  f.tick();
  await call(f, 'reply', { id, outcome: 'blocked', body: '等待' });
  emit(f, 'before_agent_start', { messageType: 'user' });
  const task = f.channel.tasks.show(task_id);
  f.channel.tasks.command(f.codex, { action: 'cancel', id: task_id, revision: task.revision, reason: '停止' });
  await assert.rejects(call(f, 'send', { kind: 'notice', parentMessageId: id, key: 'test',
    subject: '进度', body: '进度' }), { code: 'TASK_CHANGED' });
  assert.equal(f.channel.messages().length, 2);
});

test('异步注入尚未开始时不误判空闲，失败后保留未读正文供重试', async t => {
  const f = fixture(t);
  await f.connect();
  const { id } = f.channel.send(f.codex, request('async'));
  const start = Promise.withResolvers();
  const send = f.pi.sendMessage;
  f.pi.sendMessage = () => start.promise;
  f.tick();
  f.tick();
  assert.equal(f.channel.get(id).status, 'inflight');
  start.reject(new Error('injection failed'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.channel.get(id).last_error, 'PI_INJECTION_FAILED');
  f.pi.sendMessage = send;
  f.tick();
  assert.ok(f.injected.at(-1)[0].content.includes('只读检查并报告'));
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
