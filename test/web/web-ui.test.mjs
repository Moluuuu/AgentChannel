import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Channel } from '../../src/core/channel.mjs';
import { registerProject } from '../../src/core/registry.mjs';
import { uiDirectory, uiHash } from '../../src/web/assets.mjs';

const source = name=>fileURLToPath(new URL('../../'+name,import.meta.url));
function fingerprint(root) {
  const files = readdirSync(root,{recursive:true,withFileTypes:true}).filter(e=>e.isFile());
  return files.map(e=>join(e.parentPath,e.name)).sort().map(path=>[path,uiHash(readFileSync(path))]);
}

test('Packaged Desktop switches UI during a claim without changing the plugin, Hub, relay or receipts',
  {timeout:40000},async t=>{
    const hub=mkdtempSync(join(tmpdir(),'channel web ui '));
    t.after(()=>rmSync(hub,{recursive:true,force:true,maxRetries:5}));
    const socket=createServer().listen(0,'127.0.0.1');
    await once(socket,'listening');
    const {port}=socket.address();
    await new Promise(resolve=>socket.close(resolve));
    const env={...process.env,CODEX_HOME:hub,AGENT_CHANNEL_CODEX_BIN:process.execPath};
    delete env.AGENT_CHANNEL_PLUGIN_ENTRY;
    const run=(...args)=>JSON.parse(execFileSync(process.execPath,args,{
      cwd:hub,env,encoding:'utf8',timeout:20000,windowsHide:true,
    }));
    const {plugin}=run(source('scripts/build-desktop.mjs'),join(hub,'market'));
    const cli=cmd=>run(join(plugin,'desktop-entry.mjs'),'--hub',hub,'--port',String(port),cmd).result;
    const ui=cmd=>run(source('scripts/update-web.mjs'),cmd,'--hub',hub);
    appendFileSync(join(plugin,'src/web/public','app.css'),'\n/* initial version */');
    const original=fingerprint(plugin);
    const project=registerProject(hub,hub);
    const c=new Channel(hub);
    const leader=c.connect({provider:'codex',role:'leader',sessionId:'lead',sessionName:'Lead'});
    const worker=c.connect({provider:'pi',role:'worker',sessionId:'test',sessionName:'Test'});
    const send=key=>c.send(leader.owner,{toSession:worker.memberId,kind:'request',key,subject:key,body:key});
    const request=send('active');
    const claim=c.receive(worker.owner);
    const queued=send('queued');
    try {
      const first=cli('start');
      const get=path=>fetch(first.url+path);
      const html=await (await get('/')).text();
      assert.match(html,/app.css\?ui=bundled/);
      const {current}=ui('update');
      assert.equal((await get('/')).headers.get('x-agent-channel-ui'),current);
      assert.match(await (await get('/app.css?ui=bundled')).text(),/initial version/);
      assert.doesNotMatch(await (await get('/app.css')).text(),/initial version/);
      assert.equal((await get('/app.js?ui=../config')).status,404);
      const seen=c.get(request.id);
      assert.equal(seen.attempts,1);
      assert.equal(seen.status,'inflight');
      assert.equal(c.get(queued.id).status,'pending');
      c.reply(worker.owner,claim.id,claim.lease_token,{body:'done',outcome:'completed'});
      const result=c.receive(leader.owner);
      assert.equal(result.reply_to,request.id);
      assert.equal(ui('update').previous,'bundled');
      assert.equal(ui('rollback').current,'bundled');
      assert.doesNotMatch(await (await get('/app.css?ui='+current)).text(),/initial version/);
      c.markRead(leader.owner,result.id,result.lease_token);
      c.ack(leader.owner,result.id,result.lease_token);
      assert.equal(c.get(result.id).status,'acked');
      assert.equal(c.receive(worker.owner).id,queued.id);
      ui('update');
      writeFileSync(join(uiDirectory(hub),current+'.json'),'corrupt');
      assert.equal((await get('/')).headers.get('x-agent-channel-ui'),'bundled');
      assert.equal((await get('/app.js?ui='+current)).status,404);
      ui('update');
      const snapshot=await (await get('/api/projects/'+project.id+'/snapshot')).json();
      assert.equal(snapshot.messages.find(m=>m.id===result.id).status,'acked');
      const after=cli('start');
      assert.equal(after.instance,first.instance);
      for (const name of ['web','relay']) assert.equal(after.units[name].pid,first.units[name].pid);
      assert.deepEqual(fingerprint(plugin),original);
    } finally {
      c.close();
      cli('stop');
    }
  });
