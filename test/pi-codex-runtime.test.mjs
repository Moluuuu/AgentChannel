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

test('真实 Pi leader 派发给托管 Codex worker 并自动收到关联回复', { skip: !enabled, timeout: 70_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-pi-codex-'));
  const project = join(root, 'project');
  const piHome = join(root, 'pi-home');
  const codexHome = join(project, '.agent-channel', 'codex-home');
  mkdirSync(project);
  mkdirSync(piHome);
  mkdirSync(codexHome, { recursive: true });
  const piProcesses = [];
  let channel, host;
  const supervisorAbort = new AbortController();
  let supervisorRun;
  let worker;
  let primeResponse = true;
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
          ? piTool('reply', { id, outcome: 'completed', body: 'Pi leader delegated successfully.' })
          : piTool('ack', { id });
      } else if (!called && text.includes('Start the Pi to Codex task')) {
        call = piTool('send', { toMemberId: worker.memberId, kind: 'request', key: 'pi-to-codex-runtime',
          subject: 'Pi to Codex runtime', body: 'Return a short completion report.' });
      }
      const frame = { id: 'chatcmpl-cross-runtime', object: 'chat.completion.chunk', created: 1, model: 'smoke', choices: [{
        index: 0, delta: { role: 'assistant', ...(call ? { tool_calls: [call] } : { content: 'Fixture turn complete.' }) },
        finish_reason: call ? 'tool_calls' : 'stop',
      }] };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`);
      return;
    }
    if (req.url.endsWith('/responses')) {
      req.resume();
      if (primeResponse) {
        primeResponse = false;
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
    host = new CodexHost(project, codexBin, { timeoutMs: 5000 });
    await host.init();
    const { thread } = await host.rpc('thread/start', { cwd: project, approvalPolicy: 'never', sandbox: 'read-only' });
    const codexMember = channel.registerSession({ provider: 'codex', role: 'worker', sessionId: thread.id,
      sessionName: 'Codex runtime worker', model: 'fixture/fixture-model' });
    worker = { memberId: codexMember.memberId };
    new ManagedCodex(channel).configure(worker.memberId, true);
    const terminal = new EventEmitter();
    createInterface({ input: host.child.stdout }).on('line', line => {
      const frame = JSON.parse(line);
      if (frame.method === 'turn/completed') terminal.emit(frame.params.threadId, frame.params.turn);
    });
    const primeDone = waitFor(terminal, thread.id, 12_000);
    await host.start(thread.id, project, { kind: 'notice' }, 'Persist the disposable Codex worker thread.');
    assert.equal((await primeDone).status, 'failed');
    await host.close();
    host = undefined;

    supervisorRun = supervise(channel, codexBin, supervisorAbort.signal, { tickMs: 25 });
    await waitForHostReady(channel);
    const leader = launchPi(piCli, project, piHome);
    piProcesses.push(leader);
    await leader.prompt('/channel connect leader');
    const members = channel.status().members;
    const leaderMember = members.find(member => member.provider === 'pi' && member.role === 'leader');
    assert.ok(leaderMember);

    const firstDone = waitFor(leader.events, 'agent_end', 20_000);
    const secondDone = (async () => {
      await firstDone;
      await waitFor(leader.events, 'agent_end', 35_000);
    })();
    await leader.prompt('Start the Pi to Codex task');
    await secondDone;

    const [request] = channel.inbox(worker.memberId);
    assert.equal(request.subject, 'Pi to Codex runtime');
    assert.equal(request.status, 'acked');
    assert.ok(request.read_at);
    const [reply] = channel.inbox(leaderMember.id);
    assert.equal(reply.reply_to, request.id);
    assert.equal(reply.outcome, 'completed');
    assert.match(reply.body, /Codex worker received/);
    assert.equal(reply.status, 'acked');
    assert.ok(reply.read_at);
    assert.equal(codexRequests, 1);

    await leader.prompt('/channel disconnect');
    assert.ok(channel.status().members.every(member => !member.online));
  } catch (error) {
    throw new Error(`Pi/Codex runtime trace: ${JSON.stringify(piProcesses.map(peer => peer.trace))}`, { cause: error });
  } finally {
    supervisorAbort.abort();
    if (supervisorRun) await supervisorRun;
    await Promise.all(piProcesses.map(peer => peer.close()));
    await host?.close();
    channel?.close();
    model.closeAllConnections();
    if (model.listening) await new Promise(resolve => model.close(resolve));
    rmSync(root, { recursive: true, force: true });
  }
});

async function waitForHostReady(channel) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (channel.db.prepare("SELECT 1 FROM events WHERE type='codex_host_ready'").get()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error('Codex Supervisor did not become ready');
}
