import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Channel } from '../../src/core/channel.mjs';
import { listProjects } from '../../src/core/registry.mjs';
import { launchPi, piTool as tool, waitFor } from '../helpers/pi-rpc.mjs';

const piCli = process.env.AGENT_CHANNEL_TEST_PI_CLI;

test('原生 Pi 正常退出立即释放；恢复同一文件在正常或异常退出后自动接回', { skip: !piCli, timeout: 35_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-pi-reconnect-'));
  const project = join(root, 'communication');
  const workspace = join(root, 'workspace');
  const home = join(root, 'pi-home');
  for (const dir of [project, workspace, home]) mkdirSync(dir);
  const session = join(root, 'original.jsonl');
  const id = randomUUID();
  writeFileSync(session, JSON.stringify({ type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd: workspace }) + '\n');
  writeFileSync(join(home, 'models.json'), JSON.stringify({ providers: { fixture: {
    baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'fixture',
    models: [{ id: 'smoke', name: 'Local fixture' }],
  } } }));
  const peers = [];
  const channel = new Channel(project);
  const member = () => channel.status().members.find(row => row.session_id === id);
  const start = async () => {
    const peer = launchPi(piCli, workspace, home, undefined, { session });
    peers.push(peer);
    assert.equal((await peer.request({ type: 'get_state' })).sessionId, id);
    return peer;
  };
  try {
    const original = await start();
    assert.equal(member(), undefined);
    assert.deepEqual(listProjects(home), []);
    await original.prompt(`/channel connect leader --project "${project}"`);
    assert.deepEqual(listProjects(home).map(p=>p.root),[channel.root]);
    assert.equal(member().online, true);
    const memberId = member().id;
    await original.close({ graceful: true });
    assert.equal(member().released, 1);
    const afterQuit = await start();
    assert.equal(member().id, memberId);
    assert.equal(member().online, true);
    await afterQuit.close({ signal: 'SIGKILL' });
    assert.equal(member().released, 0);
    assert.equal(member().online, true);
    const afterCrash = await start();
    assert.equal(member().id, memberId);
    assert.equal(channel.events().filter(event => event.type === 'connected').length, 3);
    await afterCrash.prompt('/channel disconnect');
    await afterCrash.close({ graceful: true });
    await start();
    assert.equal(member().released, 1);
  } catch (error) {
    throw new Error(`Pi lifecycle RPC trace: ${JSON.stringify(peers.map(peer => peer.trace))}`, { cause: error });
  } finally {
    await Promise.all(peers.map(peer => peer.close()));
    channel.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('两个原生 Pi 进程完成重投与回执，Worker 在活跃轮次结束后响应断开请求', { skip: !piCli, timeout: 80_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-pi-runtime-'));
  const project = join(root, 'channel project');
  const leaderWorkspace = join(root, 'leader workspace');
  const workerWorkspace = join(root, 'worker workspace');
  const home = join(root, 'pi-home');
  mkdirSync(project);
  mkdirSync(leaderWorkspace);
  mkdirSync(workerWorkspace);
  mkdirSync(home);
  const peers = [];
  let channel, workerId;
  let interrupted;
  const modelStarted=Promise.withResolvers();
  const modelAborted=Promise.withResolvers();
  const turnHasStarted = Promise.withResolvers();
  const allowTurnToFinish = Promise.withResolvers();
  const model = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
    let raw = '';
    for await (const part of req) raw += part;
    const { messages } = JSON.parse(raw);
    const content = messages.findLast(item => item.role === 'user')?.content;
    const text = Array.isArray(content) ? content.map(part => part.text).join('\n') : content ?? '';
    if (text.includes('Hold the Worker turn for connection control')) {
      turnHasStarted.resolve();
      await allowTurnToFinish.promise;
    }
    const result = messages.at(-1).role === 'tool' ? messages.at(-2)?.tool_calls?.[0]?.function?.name : undefined;
    const incoming = text.match(/消息ID=([^；]+)；任务ID=[^；]+；类型=(request|reply|notice)；尝试=(\d+)/);
    const reminder = text.match(/回执检查.*消息ID=([^；]+)；/);
    const followUp = text.match(/parentMessageId=([a-f0-9-]{36})/);
    let call;
    if (reminder && text.includes('agent_channel_reply') && !result &&
        messages.some(m => JSON.stringify(m.content).includes('deliberately omit report'))) {
      call = tool('reply', { id: reminder[1], outcome: 'blocked', body: 'Need user input' });
    } else if (followUp && !result) {
      call = tool('send', { kind: 'notice', key: 'follow-up', subject: 'Update', body: 'User resolved the blocker',
        parentMessageId: followUp[1] });
    } else if (incoming) {
      const [, id, kind, attempt] = incoming;
      if (id===interrupted) {
        res.on('close',modelAborted.resolve);
        modelStarted.resolve();
        return;
      }
      if (kind !== 'request' || attempt !== '1' || text.includes('switch direction') || text.includes('deliberately omit report')) {
        if (!result) call = tool('read', { id });
        if (result === 'agent_channel_read' && kind === 'request' && !text.includes('deliberately omit report'))
          call = tool('reply', { id, outcome: 'completed', body: 'Pi worker received the request' });
      }
    } else if (!result && text.includes('Start the Pi round trip')) {
      call = tool('send', { toMemberId: workerId, kind: 'request', key: 'pi-runtime-smoke',
        subject: 'Pi runtime smoke', body: 'Check the live receipt path' });
    }
    const frame = { id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: 'smoke', choices: [{
      index: 0, delta: { role: 'assistant', ...(call ? { tool_calls: [call] } : { content: 'Fixture turn complete.' }) },
      finish_reason: call ? 'tool_calls' : 'stop',
    }] };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`);
  });
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    writeFileSync(join(home, 'models.json'), JSON.stringify({ providers: { fixture: {
      baseUrl: `http://127.0.0.1:${model.address().port}/v1`, api: 'openai-completions', apiKey: 'fixture',
      models: [{ id: 'smoke', name: 'Loopback smoke test' }],
    } } }));
    const leader = launchPi(piCli, leaderWorkspace, home);
    peers.push(leader);
    const worker = launchPi(piCli, workerWorkspace, home);
    peers.push(worker);
    await Promise.all([
      leader.prompt(`/channel connect leader --project "${project}"`),
      worker.prompt(`/channel connect worker --project "${project}"`),
    ]);
    channel = new Channel(project);
    const members = channel.status().members;
    assert.equal(members.length, 2);
    workerId = members.find(member => member.role === 'worker').id;
    const workerDone = (async () => {
      await waitFor(worker.events, 'agent_settled');
      await waitFor(worker.events, 'agent_settled', 30_000);
    })();
    const received = waitFor(leader.events, 'agent_settled');
    const roundTrip = (async () => {
      await received;
      await waitFor(leader.events, 'agent_settled', 55_000);
    })();
    await Promise.all([leader.prompt('Start the Pi round trip'), workerDone, roundTrip]);
    const [request] = channel.inbox(workerId);
    assert.equal(request?.subject, 'Pi runtime smoke');
    assert.ok(request.read_at);
    assert.equal(request.status, 'acked');
    assert.equal(request.attempts, 2);
    assert.ok(channel.events().some(event => event.message_id === request.id && event.type === 'retry' &&
      event.detail.reason === 'PI_RUN_UNCONFIRMED'));
    const [reply] = channel.inbox(members.find(member => member.role === 'leader').id);
    assert.equal(reply.reply_to, request.id);
    assert.equal(reply.outcome, 'completed');
    assert.ok(reply.read_at);
    assert.equal(reply.status, 'acked');
    assert.equal(reply.attempts, 1);
    const leaderOwner = channel.db.prepare("SELECT owner FROM members WHERE role='leader'").get().owner;
    const task=input=>channel.tasks.command(leaderOwner,input);
    const reported = waitFor(worker.events, 'agent_settled');
    const blocked = task({action:'create',key:'report',title:'Report check',body:'deliberately omit report',worker:workerId});
    await reported;
    assert.equal(channel.get(blocked.message).attempts, 1);
    assert.equal(task({ action:'show', id:blocked.id }).state, 'blocked');
    const update = waitFor(worker.events, 'agent_settled');
    await worker.prompt('Continue after user approval');
    await update;
    const notices = channel.messages().filter(m => m.kind === 'notice' && m.parent_message_id === blocked.message);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].task_id, blocked.id);
    assert.equal(task({action:'show',id:blocked.id}).state, 'blocked');
    const job=task({action:'create',key:'correction',title:'Pi correction',body:'Hold until corrected',worker:workerId});
    interrupted=job.message;
    const aborted=waitFor(worker.events,'agent_end');
    await Promise.race([modelStarted.promise,aborted.then(()=>assert.fail('Worker did not reach model'))]);
    const {id,revision,message,attempt}=task({action:'show',id:job.id});
    task({action:'correct',id,revision,message,attempt,reason:'switch direction'});
    await aborted;
    const resumed=waitFor(worker.events,'agent_end');
    await Promise.race([modelAborted.promise,resumed.then(()=>assert.fail('Old model stream still open'))]);
    await resumed;
    const corrected=task({action:'show',id});
    assert.equal(channel.get(interrupted).status,'superseded');
    assert.equal(corrected.state,'review');
    assert.equal(channel.get(corrected.result).reply_to,corrected.message);
    const finishedWork = waitFor(worker.events, 'agent_end');
    await worker.prompt('Hold the Worker turn for connection control');
    await Promise.race([turnHasStarted.promise, finishedWork.then(() => {
      throw new Error('The Worker turn ended before reaching the test model');
    })]);
    const diagnosis = channel.workerConnection(leaderOwner, { action: 'diagnose', memberId: workerId });
    assert.equal(diagnosis.processState, 'alive');
    channel.workerConnection(leaderOwner, { action: 'request-disconnect', memberId: workerId,
      connectionId: diagnosis.connectionId, reason: 'Pi RPC fixture' });
    assert.equal(channel.status().members.find(member => member.id === workerId).released, 0);
    const disconnected = waitFor(worker.events, 'extension_ui_request', 15_000);
    allowTurnToFinish.resolve();
    await finishedWork;
    assert.match((await disconnected).message, /已在当前轮次结束后/);
    await leader.prompt('/channel disconnect');
    assert.ok(channel.status().members.every(member => !member.online));
  } catch (error) {
    throw new Error(`Pi RPC frame trace: ${JSON.stringify(peers.map(peer => peer.trace))}`, { cause: error });
  } finally {
    allowTurnToFinish.resolve();
    await Promise.all(peers.map(peer => peer.close()));
    channel?.close();
    model.closeAllConnections();
    if (model.listening) await new Promise(resolve => model.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});
