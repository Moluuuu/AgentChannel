import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { health } from '../../src/adapters/codex-desktop/hub.mjs';
import { listProjects,registerProject } from '../../src/core/registry.mjs';

const path = name=>fileURLToPath(new URL('../../'+name,import.meta.url));
function fixture(t) {
  const hub = mkdtempSync(join(tmpdir(),'channel hub '));
  t.after(()=>rmSync(hub,{recursive:true,force:true,maxRetries:5}));
  return hub;
}

test('Parallel CLI registrations share the same directory and preserve chosen labels', async t=>{
  const root = fixture(t);
  const hub = join(root,'hub');
  await Promise.all(Array.from({length:7}, async (_,i)=>{
    const project = join(root,'project'+i);
    mkdirSync(project);
    const child = spawn(process.execPath,[path('bin/agent-channel.mjs'),'project-add','--root',project,'--name','Name '+i],{
      cwd:root,env:{...process.env,AGENT_CHANNEL_DESKTOP_DATA:hub},windowsHide:true,stdio:'ignore',
    });
    const [code] = await once(child,'close');
    assert.equal(code,0);
  }));
  registerProject(hub,join(root,'project0'));
  assert.deepEqual(listProjects(hub).map(p=>p.name).sort(),Array.from({length:7},(_,i)=>'Name '+i));
});

test('An occupied Web port prevents a second installation from dispatching messages', async t=>{
  const hub=fixture(t);
  const socket=createServer().listen(0,'127.0.0.1');
  t.after(()=>socket.close());
  await once(socket,'listening');
  const result=spawnSync(process.execPath,[path('src/adapters/codex-desktop/entry.mjs'),'--hub',hub,'start'],{
    env:{...process.env,AGENT_CHANNEL_DESKTOP_PORT:String(socket.address().port)},
    windowsHide:true,encoding:'utf8',timeout:18000,
  });
  assert.equal(JSON.parse(result.stderr).error.code,'EADDRINUSE');
  const current=health(hub);
  assert.equal(current.status,'stopped');
  assert.equal(current.units.relay.since,undefined);
});

test('Single hub restarts failed units independently and keeps the project directory', {timeout:50000}, async t=>{
  const hub = fixture(t);
  const project = registerProject(hub,hub);
  const socket = createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const {port}=socket.address();
  await new Promise(resolve=>socket.close(resolve));
  const build = spawnSync(process.execPath,[path('scripts/build-desktop.mjs'),join(hub,'market')],{encoding:'utf8',windowsHide:true});
  assert.equal(build.status,0,build.stderr);
  const entry = join(JSON.parse(build.stdout).plugin,'desktop-entry.mjs');
  const options = {cwd:hub,env:{...process.env,AGENT_CHANNEL_DESKTOP_PORT:String(port),CODEX_HOME:hub,
    AGENT_CHANNEL_CODEX_BIN:process.execPath},windowsHide:true,encoding:'utf8',timeout:20000};
  const run = command=>{
    const result = spawnSync(process.execPath,[entry,'--hub',hub,command],options);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout).result;
  };
  const until = async predicate=>{
    for (let i=0;i<100;i++){
      const value=health(hub);
      if (predicate(value)) return value;
      await delay(100);
    }
    assert.fail(JSON.stringify(health(hub)));
  };
  try {
    const first = run('start');
    assert.equal(run('start').instance,first.instance);
    assert.equal((await (await fetch(first.url+'/api/health')).json()).instance,first.instance);
    let current=first;
    for (const [kind,other] of [['web','relay'],['relay','web']]) {
      const prior = current;
      assert.equal(health(hub).instance,first.instance);
      process.kill(prior.units[kind].pid,'SIGKILL');
      current = await until(x=>x.status==='running' && x.units[kind].restarts===1);
      assert.equal(current.units[other].pid,prior.units[other].pid);
      assert.notEqual(current.units[kind].pid,prior.units[kind].pid);
      const result = await (await fetch(first.url+'/api/projects')).json();
      assert.equal(result.projects[0].id,project.id);
    }
    process.kill(current.pid,'SIGKILL');
    const recovered=await until(x=>x.status==='running' && x.instance!==first.instance);
    assert.notEqual(recovered.pid,current.pid);
    assert.equal((await (await fetch(first.url+'/api/projects')).json()).projects[0].id,project.id);
  } finally { assert.equal(run('stop').status,'stopped'); }
});
