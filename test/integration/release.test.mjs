import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Channel } from '../../src/core/channel.mjs';
import { diagnose,migrate,release } from '../../src/core/maintenance.mjs';
import { openAdapter } from '../../src/sdk/adapter.mjs';
import { login } from '../../src/adapters/codex-desktop/login.mjs';

function fixture(t) {
  const base=mkdtempSync(join(tmpdir(),'ac release '));
  t.after(()=>rmSync(base,{recursive:true,force:true,maxRetries:3}));
  return base;
}

test('v5 upgrade and guarded rollback preserve pending, read, reply and ACK evidence', t=>{
  const root=fixture(t);
  const c=new Channel(root);
  let expected;
  const evidence=db=>db.prepare('SELECT id,read_at,acked_at,reply_to,body,attempts,status FROM messages ORDER BY rowid').all();
  try {
    const l=c.connect({provider:'codex',role:'leader',sessionId:'a',sessionName:'a'});
    const w=c.connect({provider:'pi',role:'worker',sessionId:'b',sessionName:'b'});
    const send=key=>c.send(l.owner,{toSession:w.memberId,kind:'request',key,subject:key,body:key});
    send('done');
    send('pending');
    for (const who of [w,l]) {
      const msg=c.receive(who.owner);
      c.markRead(who.owner,msg.id,msg.lease_token);
      if (who===w) c.reply(who.owner,msg.id,msg.lease_token,{outcome:'completed',body:'result'});
      else c.ack(who.owner,msg.id,msg.lease_token);
    }
    c.db.exec('DROP TABLE task_history; DROP TABLE task_dependencies; DROP TABLE tasks; PRAGMA user_version=5');
    assert.throws(()=>migrate('upgrade',root),{code:'PROJECT_BUSY'});
    c.disconnect(l.owner);
    c.disconnect(w.owner);
    expected=evidence(c.db);
  } finally { c.close(); }
  assert.equal(diagnose(root).state,'upgrade_required');
  assert.throws(()=>new Channel(root),{code:'UPGRADE_REQUIRED'});
  const {snapshot}=migrate('upgrade',root);
  assert.equal(diagnose(root).database,6);
  const reader=new Channel(root,{readOnly:true});
  try { assert.deepEqual(evidence(reader.db),expected); } finally { reader.close(); }
  assert.equal(migrate('rollback',root,snapshot).to,5);
  const second=migrate('upgrade',root);
  const writer=new Channel(root);
  try {
    assert.deepEqual(evidence(writer.db),expected);
    const w=writer.connect({provider:'pi',role:'worker',sessionId:'b',sessionName:'b'});
    const pending=writer.receive(w.owner);
    assert.equal(pending.body,'pending');
    writer.reply(w.owner,pending.id,pending.lease_token,{body:'after',outcome:'completed'});
    writer.disconnect(w.owner);
    assert.throws(()=>migrate('rollback',root,second.snapshot),{code:'PROJECT_CHANGED'});
    assert.equal(writer.get(pending.id).status,'acked');
  } finally { writer.close(); }
});

test('A third-party adapter uses opaque, attempt-bound callbacks and explicit idle handoff',t=>{
  const project=fixture(t);
  const open=(provider,role)=>openAdapter({project,provider,role,sessionName:role,sessionId:'same-id'});
  const leader=open('example','leader');
  const worker=open('example_worker','worker');
  try {
    assert.notEqual(leader.memberId,worker.memberId);
    const task=leader.task({action:'create',worker:worker.memberId,key:'one',title:'Test',body:'initial'});
    assert.equal(worker.receive({idle:false}),null);
    const run=worker.receive({idle:true});
    assert.ok(!JSON.stringify(run).includes('lease_token'));
    run.read();
    run.renew();
    const progress=run.progress({progress:20,direction:'first',revision:2});
    const update=leader.receive({idle:true});
    update.read();
    update.ack();
    leader.task({action:'correct',id:task.id,revision:progress.revision,message:task.message,attempt:1,reason:'switch'});
    run.stopped(run.control().revision);
    const replacement=worker.receive({idle:true});
    assert.throws(()=>run.reply({outcome:'completed',body:'stale'}),{code:'LEASE_FENCED'});
    replacement.reply({outcome:'completed',body:'fixed'});
    const reply=leader.receive({idle:true});
    assert.equal(reply.read().reply_to,replacement.message.id);
    reply.ack();
    assert.equal(leader.broadcast({subject:'post',body:'notice',key:'room'}).deliveries.length,1);
  } finally {worker.disconnect();leader.disconnect();}
});

test('All command entry points report the same version and use explicit roots without creating a database',t=>{
  const root=fixture(t);
  for (const entry of ['cli.mjs','bin/agent-channel.mjs','src/adapters/codex-desktop/entry.mjs']) {
    const run=(...args)=>{
      const result=spawnSync(process.execPath,[fileURLToPath(new URL('../../'+entry,import.meta.url)),...args],
        {windowsHide:true,encoding:'utf8',cwd:root,env:{...process.env,AGENT_CHANNEL_DESKTOP_DATA:root}});
      assert.equal(result.status,0,result.stderr);
      return JSON.parse(result.stdout).result;
    };
    assert.deepEqual(run('version'),release);
    if(!entry.endsWith('/entry.mjs')) assert.equal(run('doctor','--project',root).state,'uninitialized');
    else assert.deepEqual(run('--hub',root,'--port','49123','login','plan'),login('plan',root,49123));
  }
});

test('A v6 queue with a legacy binding keeps pending work and rejects takeover or new dispatch', t => {
  const root = fixture(t);
  const c = new Channel(root);
  try {
    const leader = c.connect({provider:'pi',role:'leader',sessionId:'lead',sessionName:'Lead'});
    const identity = {provider:'codex',role:'worker',sessionId:'worker',sessionName:'Worker'};
    const worker = c.connect(identity);
    const send = key => c.send(leader.owner,{kind:'request',toSession:worker.memberId,key,subject:key,body:key});
    const existing = send('original');
    c.disconnect(worker.owner);
    c.db.prepare('INSERT INTO codex_managed(member_id) VALUES(?)').run(worker.memberId);
    assert.deepEqual(diagnose(root).legacyBindings,[worker.memberId]);
    assert.throws(() => c.connect(identity),{code:'MANAGED_RECEIVER'});
    assert.throws(() => send('another'),{code:'MANAGED_RECEIVER'});
    assert.equal(send('original').id,existing.id);
    assert.deepEqual(c.inbox(worker.memberId).map(m=>[m.id,m.status,m.attempts]),[[existing.id,'pending',0]]);
  } finally { c.close(); }
});
