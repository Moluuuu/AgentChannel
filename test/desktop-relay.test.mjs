import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { Channel } from '../channel.mjs';
import { registerProject } from '../project-registry.mjs';
import { DesktopState, startDesktopRelay } from '../desktop-relay.mjs';
import { createWebServer } from '../web.mjs';

test('Web Active/Done, loaded direct, cold link once, persistent wake dedup and original ACK', async t => {
  const hub=mkdtempSync(join(tmpdir(),'agent-channel-desktop-test-'));
  const root=join(hub,'isolated');
  mkdirSync(root);
  const project=registerProject(hub,root);
  const c=new Channel(root);
  const state=new DesktopState(hub);
  const server=createWebServer({hubRoot:hub,desktop:state});
  const leader=c.connect({provider:'codex',role:'leader',sessionId:'10000000-0000-4000-a000-000000000001',sessionName:'Leader'});
  const worker=c.connect({provider:'codex',role:'worker',sessionId:'10000000-0000-4000-a000-000000000002',sessionName:'Worker'});
  state.bind(project.id,worker.sessionId,worker);
  state.bind(project.id,leader.sessionId,leader);
  const calls=[];
  const transport={
    presence: (id)=>id===leader.sessionId?'loaded':'unloaded',
    queue:(id,notice)=>{calls.push(['queue',id,notice]);return true;},
    open:(id)=>{calls.push(['open',id]);return true;},
  };
  const relay=startDesktopRelay({hub,state,transport,entry:'C:/desktop-entry.mjs',tickMs:0,onError:e=>{throw e;}});
  let otherState, otherRelay;
  t.after(async()=>{
    otherRelay?.close();otherState?.close();
    relay.close();
    if(server.listening)await new Promise(r=>server.close(r));
    state.close();c.close();
    rmSync(hub,{recursive:true,force:true});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url=`http://127.0.0.1:${server.address().port}`;
  const set=(mode,origin=url)=>fetch(`${url}/api/projects/${project.id}/desktop?mode=${mode}`,{method:'POST',headers:{Origin:origin}});
  const msg=key=>c.send(leader.owner,{toSession:worker.memberId,kind:'request',key,subject:key,body:'DO-NOT-COPY-WIRE-BODY'});
  const first=msg('request');
  relay.tick();
  assert.deepEqual(calls,[]);
  assert.equal((await set('active','https://untrusted.example')).status,403);
  assert.equal((await set('active')).status,200);
  relay.tick();
  otherState=new DesktopState(hub);
  otherRelay=startDesktopRelay({hub,state:otherState,transport,entry:'C:/desktop-entry.mjs',tickMs:0});
  otherRelay.tick();
  assert.deepEqual(calls.map(call=>call.slice(0,2)),[['queue',worker.sessionId],['open',worker.sessionId]]);
  assert.ok(!calls[0][2].includes('DO-NOT-COPY-WIRE-BODY'));
  assert.equal(c.receive(worker.owner,'wrong-id'),null);
  const claim=c.receive(worker.owner,first.id);
  c.markRead(worker.owner,claim.id,claim.lease_token);
  const reply=c.reply(worker.owner,claim.id,claim.lease_token,{outcome:'completed',body:'finished'});
  relay.tick();
  otherRelay.tick();
  assert.deepEqual(calls.map(call=>call.slice(0,2)),[['queue',worker.sessionId],['open',worker.sessionId],['queue',leader.sessionId]]);
  const received=c.receive(leader.owner,reply.id);
  c.markRead(leader.owner,received.id,received.lease_token);
  assert.equal(c.ack(leader.owner,received.id,received.lease_token).reply_to,first.id);

  const inProgress=msg('in-progress');
  const work=c.receive(worker.owner,inProgress.id);
  const held=msg('still-pending');
  assert.equal((await set('done')).status,200);
  relay.tick();
  assert.equal(c.get(held.id).status,'pending');
  assert.equal(c.get(work.id).status,'inflight');
  c.reply(worker.owner,work.id,work.lease_token,{outcome:'completed',body:'done does not interrupt'});
  relay.tick();
  assert.equal(calls.length,3);
  assert.equal(c.get(work.id).status,'acked');
});

test('Restoring an archived Desktop worker requires a fresh Desktop binding before wake', t => {
  const hub = mkdtempSync(join(tmpdir(), 'agent-channel-worker-relay-'));
  const project = registerProject(hub, hub);
  const channel = new Channel(hub);
  const state = new DesktopState(hub);
  const config = { provider: 'codex', role: 'worker', sessionId: '10000000-0000-4000-a000-000000000003', sessionName: 'Worker' };
  const worker = channel.connect(config);
  const leader = channel.connect({ provider: 'pi', role: 'leader', sessionId: 'pi', sessionName: 'Leader' });
  state.bind(project.id, worker.sessionId, worker);
  state.setMode(project.id, 'active');
  const wakes = [];
  const transport = { presence: () => 'loaded', queue: id => { wakes.push(id); return true; } };
  const relay = startDesktopRelay({ hub, state, transport, entry: 'desktop-entry.mjs', tickMs: 0, onError: error => { throw error; } });
  t.after(() => { relay.close(); state.close(); channel.close(); rmSync(hub, { recursive: true, force: true }); });

  channel.disconnect(worker.owner);
  channel.setWorkerArchived(worker.memberId, true);
  relay.tick();
  assert.deepEqual(wakes, []);
  channel.setWorkerArchived(worker.memberId, false);
  const reopened = channel.connect(config);
  assert.equal(reopened.memberId, worker.memberId);
  channel.send(leader.owner, { toSession: worker.memberId, kind: 'notice', key: 'restored', subject: 'Restored', body: 'Fixture' });
  relay.tick();
  assert.deepEqual(wakes, []);
  state.bind(project.id, reopened.sessionId, reopened);
  relay.tick();
  assert.deepEqual(wakes, [worker.sessionId]);
});
