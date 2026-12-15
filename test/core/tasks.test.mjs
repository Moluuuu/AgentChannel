import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Channel } from '../../src/core/channel.mjs';

function setup(t) {
  const root=mkdtempSync(join(tmpdir(),'ac-tasks-'));
  let now=Date.now();
  const c=new Channel(root,{clock:()=>now});
  t.after(()=>{c.close();rmSync(root,{recursive:true,force:true});});
  const connect=(provider,role)=>c.connect({provider,role,sessionName:role,sessionId:randomUUID()});
  const leader=connect('pi','leader'), worker=connect('codex','worker'), other=connect('pi','worker');
  const cmd=(input,member=leader,lease)=>c.tasks.command(member.owner,input,lease);
  const create=(key,extra={})=>cmd({action:'create',key,title:key,body:'task '+key,worker:worker.memberId,...extra});
  const update=(task,action,extra={},member,token)=>cmd({action,id:task.id,revision:task.revision,
    message:task.message,attempt:task.attempt,reason:action+' reason',...extra},member,token);
  const show=task=>cmd({action:'show',id:task.id});
  const finish=(msg,actor=worker,outcome='completed')=>c.reply(actor.owner,msg.id,msg.lease_token,{body:'evidence',outcome});
  return {root,c,leader,worker,other,cmd,create,update,show,finish,advance:ms=>{now+=ms;}};
}

test('A high priority assignment overtakes queued work but never takes a running lease',t=>{
  const {c,worker,create,finish}=setup(t);
  const first=create('first');
  const a=c.receive(worker.owner);
  const normal=create('normal');
  const urgent=create('urgent',{priority:1});
  assert.equal(create('urgent',{priority:1}).id,urgent.id);
  assert.throws(()=>create('urgent'),{code:'IDEMPOTENCY_CONFLICT'});
  assert.equal(c.receive(worker.owner),null);
  assert.equal(a.id,first.message);
  finish(a);
  assert.equal(c.receive(worker.owner,normal.message,1),null);
  assert.equal(c.receive(worker.owner).id,urgent.message);
});

test('Review releases dependencies exactly once and a parent waits for its children',t=>{
  const {c,worker,other,create,update,show,finish,root}=setup(t);
  const parent=create('parent');
  const child=create('child',{parent:parent.id,worker:other.memberId});
  const pending=create('waiting',{dependencies:[parent.id]});
  assert.throws(()=>create('cycle',{parent:child.id,dependencies:[parent.id]}),{code:'TASK_CYCLE'});
  assert.throws(()=>create('indirect',{parent:child.id,dependencies:[pending.id]}),{code:'TASK_CYCLE'});
  assert.equal(c.messages().length,3);
  finish(c.receive(worker.owner));
  assert.equal(c.receive(worker.owner),null);
  assert.throws(()=>update(show(parent),'accept'),{code:'CHILD_OPEN'});
  finish(c.receive(other.owner),other);
  update(show(child),'accept');
  const review=show(parent);
  update(review,'accept');
  assert.throws(()=>update(review,'accept'),{code:'TASK_CHANGED'});
  assert.equal(c.receive(worker.owner).id,pending.message);
  const reader=new Channel(root,{readOnly:true});
  try { assert.equal(reader.tasks.show(parent.id).state,'accepted'); } finally {reader.close();}
});

test('Correction binds to the active revision and revokes the old lease only at a worker checkpoint',t=>{
  const {c,worker,other,create,update,show,finish}=setup(t);
  const job=create('work');
  const msg=c.receive(worker.owner);
  const active=show(job);
  const progress=update(active,'progress',{progress:40,direction:'parse',blocker:'needs data'},worker,msg.lease_token);
  assert.equal(c.inbox(c.leader().id)[0].parent_message_id,msg.id);
  assert.throws(()=>update(active,'correct'),{code:'TASK_CHANGED'});
  assert.throws(()=>update(progress,'correct',{},other),{code:'LEADER_REQUIRED'});
  assert.throws(()=>update(progress,'correct',{attempt:2}),{code:'ATTEMPT_CHANGED'});
  create('urgent',{priority:1});
  const waiting=update(progress,'correct');
  assert.equal(waiting.state,'stopping');
  assert.equal(c.get(msg.id).status,'inflight');
  assert.throws(()=>finish(msg),{code:'CONTROL_PENDING'});
  assert.throws(()=>update(waiting,'yield',{},other,msg.lease_token),{code:'CONTROL_CHANGED'});
  const next=update(waiting,'yield',{},worker,msg.lease_token);
  assert.equal(c.get(msg.id).status,'superseded');
  assert.throws(()=>finish(msg),{code:'LEASE_FENCED'});
  const fixed=c.receive(worker.owner);
  assert.equal(fixed.id,next.message);
  assert.match(fixed.body,/parse[\s\S]*correct reason/);
  assert.equal(fixed.parent_message_id,msg.id);
  finish(fixed);
  assert.equal(show(job).state,'review');
  assert.ok(!JSON.stringify(show(job)).includes(msg.lease_token));
});

test('Pause, resume, reassign, retry, reject, cancel keep task history',t=>{
  const {c,worker,other,create,update,show,finish}=setup(t);
  const job=create('test');
  const paused=update(job,'pause');
  assert.equal(c.receive(worker.owner),null);
  update(paused,'resume');
  const first=c.receive(worker.owner);
  const move=update(show(job),'reassign',{worker:other.memberId});
  assert.equal(c.receive(other.owner),null);
  update(move,'yield',{},worker,first.lease_token);
  finish(c.receive(other.owner),other,'blocked');
  update(show(job),'retry');
  finish(c.receive(other.owner),other);
  const rework=update(show(job),'reject');
  assert.equal(rework.worker,other.memberId);
  assert.equal(update(rework,'cancel').state,'cancelled');
  assert.equal(c.receive(other.owner),null);
  assert.equal(c.messages().filter(m=>m.kind==='reply').length,2);
});

test('An expired lease during reassignment never silently dispatches to another worker',t=>{
  const {c,worker,other,create,update,show,advance}=setup(t);
  const task=create('slow');
  c.receive(worker.owner);
  update(show(task),'reassign',{worker:other.memberId});
  advance(c.policy.leaseMs+1);
  assert.equal(c.receive(other.owner),null);
  assert.equal(show(task).state,'uncertain');
  assert.equal(c.receive(worker.owner),null);
  update(show(task),'reassign',{worker:other.memberId,reason:'verified stopped'});
  assert.equal(c.receive(other.owner).task_id,task.id);
});

test('Unstarted tasks time out, while active work retains its lease and a manual retry preserves prior instructions',t=>{
  const {c,worker,create,advance,show,update}=setup(t);
  const deadline=c.clock()+100;
  const first=create('running',{deadline});
  const run=c.receive(worker.owner);
  const late=create('expired',{deadline,dependencies:[first.id]});
  update(late,'correct',{reason:'include the original correction'});
  advance(101);
  c.receive(worker.owner);
  assert.equal(c.get(run.id).status,'inflight');
  assert.equal(show(first).overdue,true);
  assert.equal(show(late).state,'failed');
  const retry=update(show(late),'retry');
  assert.equal(retry.state,'waiting');
  assert.match(c.get(retry.message).body,/include the original correction/);
});
