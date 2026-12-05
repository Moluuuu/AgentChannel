import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Channel } from '../channel.mjs';
import { CodexHost, supervise } from '../codex-supervisor.mjs';
import { ManagedCodex } from '../managed-codex.mjs';
import { launchPi, piTool, waitFor } from './helpers/pi-rpc.mjs';

const codexBin = process.env.AGENT_CHANNEL_TEST_CODEX_BIN;
const piCli = process.env.AGENT_CHANNEL_TEST_PI_CLI;
const enabled = Boolean(codexBin && piCli);

test('一个 Codex leader 协调 Codex worker 与两个 Pi worker', { skip: !enabled, timeout: 85_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-codex-leader-'));
  const project = join(root, 'project');
  const piHome = join(root, 'pi-home');
  const codexHome = join(project, '.agent-channel', 'codex-home');
  mkdirSync(project);
  mkdirSync(piHome);
  mkdirSync(codexHome, { recursive: true });
  const piProcesses = [];
  let channel, primeHost;
  const supervisorAbort = new AbortController();
  let supervisorRun;
  let primeResponses = 2;
  let codexRequests = 0;
  const model = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(404).end(); return; }
    if (req.url === '/v1/chat/completions') {
      let raw = '';
      for await (const part of req) raw += part;
      const { messages } = JSON.parse(raw);
      const content = messages.findLast(item => item.role === 'user')?.content;
      const text = Array.isArray(content) ? content.map(part => part.text).join('\n') : content ?? '';
      const last = messages.at(-1);
      const called = last.role === 'tool' ? messages.at(-2)?.tool_calls?.[0]?.function?.name : undefined;
      const incoming = text.match(/消息ID=([^；]+)；任务ID=[^；]+；类型=(request|reply)；尝试=(\d+)/);
      let call;
      if (incoming) {
        const [, id, kind] = incoming;
        if (!called) call = piTool('read', { id });
        else if (called === 'agent_channel_read') call = kind === 'request'
          ? piTool('reply', { id, outcome: 'completed', body: 'Pi worker report delivered.' })
          : piTool('ack', { id });
      } else if (!called && text.includes('Start Pi worker report')) {
        const key = text.includes('report A') ? 'codex-leader-pi-worker-a' : 'codex-leader-pi-worker-b';
        call = piTool('send', { kind: 'request', key, subject: key, body: 'Report your worker status to the project leader.' });
      }
      const frame = { id: 'chatcmpl-codex-leader', object: 'chat.completion.chunk', created: 1, model: 'smoke', choices: [{
        index: 0, delta: { role: 'assistant', ...(call ? { tool_calls: [call] } : { content: 'Fixture turn complete.' }) },
        finish_reason: call ? 'tool_calls' : 'stop',
      }] };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`);
      return;
    }
    if (req.url.endsWith('/responses')) {
      req.resume();
      if (primeResponses > 0) {
        primeResponses--;
        res.writeHead(400, { 'Content-Type': 'application/json' }).end('{"error":{"message":"prime fixture","type":"invalid_request_error"}}');
        return;
      }
      codexRequests++;
      const item = { id: `codex-result-${codexRequests}`, type: 'message', role: 'assistant', status: 'completed',
        phase: 'final_answer', content: [{ type: 'output_text',
          text: '{"outcome":"completed","body":"Codex worker received and completed the task."}', annotations: [] }] };
      const frames = [{ type: 'response.output_item.done', item },
        { type: 'response.completed', response: { id: `codex-response-${codexRequests}`, status: 'completed' } }];
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(''));
      return;
    }
    res.writeHead(404).end();
  });
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const endpoint = `http://127.0.0.1:${model.address().port}/v1`;
    writeFileSync(join(piHome, 'models.json'), JSON.stringify({ providers: { fixture: {
      baseUrl: endpoint, api: 'openai-completions', apiKey: 'fixture', models: [{ id: 'smoke', name: 'Loopback smoke test' }],
    } } }));
    writeFileSync(join(codexHome, 'config.toml'), `model = "fixture-model"\nmodel_provider = "fixture"\n\n` +
      `[model_providers.fixture]\nname = "Loopback fixture"\nbase_url = "${endpoint}"\n` +
      'wire_api = "responses"\nrequest_max_retries = 0\nstream_max_retries = 0\n\n' +
      '[features]\nplugins = false\nremote_plugin = false\n');

    channel = new Channel(project);
    primeHost = new CodexHost(project, codexBin, { timeoutMs: 5000 });
    await primeHost.init();
    const leaderThread = await primeThread(primeHost, project, 'Codex leader');
    const workerThread = await primeThread(primeHost, project, 'Codex worker');
    const leaderInfo = channel.registerSession({ provider: 'codex', role: 'leader', sessionId: leaderThread,
      sessionName: 'Codex project leader', model: 'fixture/fixture-model' });
    const workerInfo = channel.registerSession({ provider: 'codex', role: 'worker', sessionId: workerThread,
      sessionName: 'Codex worker', model: 'fixture/fixture-model' });
    const managed = new ManagedCodex(channel);
    managed.configure(leaderInfo.memberId, true);
    managed.configure(workerInfo.memberId, true);
    const leaderEndpoint = channel.connect({ provider: 'codex', role: 'leader', sessionId: leaderThread,
      sessionName: 'Codex project leader', model: 'fixture/fixture-model' });
    await primeHost.close();
    primeHost = undefined;

    supervisorRun = supervise(channel, codexBin, supervisorAbort.signal, { tickMs: 25 });
    await waitForHostReady(channel);
    const codexTask = channel.send(leaderEndpoint.owner, { toSession: workerInfo.memberId,
      kind: 'request', key: 'codex-leader-to-codex-worker', subject: 'Leader to Codex worker', body: 'Complete one isolated task.' });

    const workerA = launchPi(piCli, project, piHome);
    const workerB = launchPi(piCli, project, piHome);
    piProcesses.push(workerA, workerB);
    await Promise.all([workerA.prompt('/channel connect worker'), workerB.prompt('/channel connect worker')]);
    const [memberA, memberB] = channel.status().members.filter(member => member.provider === 'pi');
    assert.equal(channel.status().leader.id, leaderInfo.memberId);

    const finishes = [workerA, workerB].map(peer => (async () => {
      await waitFor(peer.events, 'agent_end', 20_000);
      await waitFor(peer.events, 'agent_end', 45_000);
    })());
    await Promise.all([
      workerA.prompt('Start Pi worker report A'),
      workerB.prompt('Start Pi worker report B'),
      ...finishes,
    ]);

    const codexRequest = channel.get(codexTask.id);
    assert.equal(codexRequest.status, 'acked');
    assert.ok(codexRequest.read_at);
    const leaderInbox = channel.inbox(leaderInfo.memberId, 100);
    const piRequests = [memberA, memberB].map(member => leaderInbox
      .find(item => item.kind === 'request' && item.sender_member_id === member.id));
    assert.ok(piRequests.every(request => request?.status === 'acked' && request.read_at),
      JSON.stringify({ piRequests, members: [memberA.id, memberB.id], events: channel.events(30) }));
    const codexWorkerReply = leaderInbox.find(item => item.reply_to === codexTask.id);
    assert.equal(codexWorkerReply?.outcome, 'completed');
    assert.equal(codexWorkerReply?.status, 'acked');
    for (const request of piRequests) {
      const reply = channel.inbox(request.sender_member_id, 100).find(item => item.reply_to === request.id);
      assert.equal(reply?.outcome, 'completed');
      assert.equal(reply?.status, 'acked');
      assert.ok(reply?.read_at);
    }
    assert.equal(codexRequests, 4);
    await Promise.all([workerA.prompt('/channel disconnect'), workerB.prompt('/channel disconnect')]);
    assert.ok(channel.status().members.filter(member => member.provider === 'pi').every(member => !member.online));
  } catch (error) {
    throw new Error(`Codex leader/Pi worker RPC trace: ${JSON.stringify(piProcesses.map(peer => peer.trace))}`, { cause: error });
  } finally {
    supervisorAbort.abort();
    if (supervisorRun) await supervisorRun;
    await Promise.all(piProcesses.map(peer => peer.close()));
    await primeHost?.close();
    channel?.close();
    model.closeAllConnections();
    if (model.listening) await new Promise(resolve => model.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

async function primeThread(host, root, label) {
  const { thread } = await host.rpc('thread/start', { cwd: root, approvalPolicy: 'never', sandbox: 'read-only' });
  const events = new EventEmitter();
  createInterface({ input: host.child.stdout }).on('line', line => {
    const frame = JSON.parse(line);
    if (frame.method === 'turn/completed') events.emit(frame.params.threadId, frame.params.turn);
  });
  const done = waitFor(events, thread.id, 12_000);
  await host.start(thread.id, root, { kind: 'notice' }, `Persist the disposable ${label} thread.`);
  assert.equal((await done).status, 'failed');
  return thread.id;
}

async function waitForHostReady(channel) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (channel.db.prepare("SELECT 1 FROM events WHERE type='codex_host_ready'").get()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Codex Supervisor did not become ready');
}
