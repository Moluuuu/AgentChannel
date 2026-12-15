import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Channel } from '../../src/core/channel.mjs';
import { launchPi, piTool, waitFor } from '../helpers/pi-rpc.mjs';

const piCli = process.env.AGENT_CHANNEL_TEST_PI_CLI;
const piPackage = process.env.AGENT_CHANNEL_TEST_PI_PACKAGE;
const build = fileURLToPath(new URL('../../scripts/build-desktop.mjs', import.meta.url));

function loopbackModel(worker) {
  return createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const { messages } = JSON.parse(raw);
    const text = JSON.stringify(messages.findLast(m => m.role === 'user')?.content);
    const previous = messages.at(-1).role === 'tool' ? messages.at(-2).tool_calls[0].function.name : null;
    const incoming = text.match(/消息ID=([^；]+)；任务ID=[^；]+；类型=(request|reply)/);
    let call;
    if (incoming) {
      const [, id, kind] = incoming;
      if (!previous) call = piTool('read', { id });
      if (previous === 'agent_channel_read') call = kind === 'request'
        ? piTool('reply', { id, outcome:'completed', body:'HELLO-AC' }) : piTool('ack', { id });
    } else if (!previous && text.includes('Run first message')) {
      call = piTool('send', { toMemberId:worker, kind:'request', key:'demo', subject:'Hello', body:'Reply HELLO-AC' });
    }
    const frame = { id:'chatcmpl-demo', object:'chat.completion.chunk', created:1, model:'smoke', choices:[{
      index:0, delta:{ role:'assistant', ...(call ? { tool_calls:[call] } : { content:'Done.' }) },
      finish_reason:call ? 'tool_calls' : 'stop',
    }] };
    res.writeHead(200, { 'Content-Type':'text/event-stream' });
    res.end('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n');
  });
}

for (const role of ['leader','worker']) {
  test('Packaged Desktop ' + role + ' and native Pi exchange HELLO-AC with a simulated App transport',
    { skip: !piCli, timeout: 60000 }, async t => {
      const hub = mkdtempSync(join(tmpdir(), 'ac mixed '));
      const project = join(hub,'channel');
      const workspace = join(hub,'work');
      const home = join(hub,'pi');
      for (const dir of [project,workspace,home]) mkdirSync(dir);
      const thread = randomUUID();
      const options = { cwd:workspace, encoding:'utf8', windowsHide:true, timeout:15000, env:{
        ...process.env, CODEX_HOME:hub, CODEX_THREAD_ID:thread, AGENT_CHANNEL_DESKTOP_DATA:hub, PI_CODING_AGENT_DIR:home,
      } };
      let pi, server, channel, state, relay;
      t.after(async () => {
        await pi?.close();
        server?.close();
        await relay?.close();
        state?.close();
        channel?.close();
        rmSync(hub,{recursive:true,force:true,maxRetries:3});
      });
      const run = (...args) => execFileSync(process.execPath,args,options);
      const plugin = process.env.AGENT_CHANNEL_TEST_DESKTOP_PLUGIN ?? JSON.parse(run(build,join(hub,'market'))).plugin;
      const entry = join(plugin,'desktop-entry.mjs');
      const desktop = (...args) => JSON.parse(run(entry,'--hub',hub,...args)).result;
      const { DesktopState, startDesktopRelay } = await import(pathToFileURL(join(plugin,'src/adapters/codex-desktop/relay.mjs')));
      const {projectId,memberId} = desktop('connect',role,'--project',project);
      server = loopbackModel(memberId);
      server.listen(0,'127.0.0.1');
      await once(server,'listening');
      writeFileSync(join(home,'models.json'), JSON.stringify({providers:{fixture:{
        baseUrl:'http://127.0.0.1:' + server.address().port + '/v1', api:'openai-completions',
        apiKey:'fixture', models:[{id:'smoke',name:'Local test'}],
      }}}));
      if (piPackage) run(piCli,'install',piPackage);
      pi = launchPi(piCli,workspace,home,undefined,{installed:Boolean(piPackage)});
      const leads = role === 'leader';
      await pi.prompt('/channel connect ' + (leads ? 'worker' : 'leader') + ' --project "' + project + '"');
      channel = new Channel(project);
      const peer = channel.status().members.find(m=>m.provider==='pi');
      assert.ok(peer?.online);
      const turn = waitFor(pi.events,'agent_end');
      if (leads) desktop('send',projectId,peer.id,'demo','Hello','Reply HELLO-AC');
      else await pi.prompt('Run first message');
      await turn;
      const [delivery] = channel.inbox(memberId);
      const notices = [];
      state = new DesktopState(hub);
      state.setMode(projectId,'active');
      relay = startDesktopRelay({ hub, state, entry, tickMs:0, onError:e=>{ throw e; }, transport:{
        presence:()=> 'loaded', queue:(id,prompt)=>{ notices.push({id,prompt}); return true; },
      } });
      await relay.tick();
      await relay.tick();
      assert.deepEqual(notices.map(n=>n.id),[thread]);
      assert.ok(notices[0].prompt.includes('claim ' + projectId + ' ' + delivery.id + ' --attempt 1'));
      const claim = desktop('claim',projectId,delivery.id,'--attempt','1');
      if (leads) desktop('ack',projectId,claim.id,'--attempt','1');
      else {
        const ack = waitFor(pi.events,'agent_end');
        desktop('reply',projectId,claim.id,'completed','HELLO-AC','--attempt','1');
        await ack;
      }
      const messages = channel.messages(10);
      const request = messages.find(m => m.kind === 'request');
      const reply = messages.find(m => m.kind === 'reply');
      assert.equal(reply.reply_to,request.id);
      assert.equal(reply.body,'HELLO-AC');
      assert.deepEqual(messages.map(m=>[m.status,m.attempts,Boolean(m.read_at)]),
        [['acked',1,true],['acked',1,true]]);
    });
}
