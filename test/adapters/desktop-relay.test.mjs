import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Channel } from '../../src/core/channel.mjs';
import { registerProject } from '../../src/core/registry.mjs';
import { DesktopState, startDesktopRelay, createWindowsDesktopTransport } from '../../src/adapters/codex-desktop/relay.mjs';
import { createWebServer } from '../../src/web/server.mjs';
import { trackClaim, observeRun } from '../../src/adapters/codex-desktop/runtime.mjs';

function fixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const hub = mkdtempSync(join(tmpdir(), 'agent-channel-delivery-'));
  const { id } = registerProject(hub, hub);
  const c = new Channel(hub);
  const state = new DesktopState(hub);
  state.setMode(id, 'active');
  const connect = role => {
    const endpoint = c.connect({ provider: 'codex', role, sessionId: randomUUID(), sessionName: role });
    state.bind(id, endpoint.sessionId, endpoint);
    return endpoint;
  };
  const leader = connect('leader'), worker = connect('worker');
  const send = (to = worker) => c.send(leader.owner, {
    toSession: to.memberId, kind: 'request', key: randomUUID(), subject: 'test', body: 'fixture',
  });
  const calls = [];
  const transport = {
    presence: () => 'loaded',
    queue: (thread, prompt) => { calls.push({ thread, prompt }); return true; },
  };
  const relay = startDesktopRelay({ hub, state, transport, entry: 'desktop-entry.mjs', tickMs: 0, onError: e => { throw e; } });
  t.after(async () => {
    await relay.close();
    c.close();
    state.close();
    rmSync(hub, { recursive: true, force: true });
  });
  return { hub, c, state, id, leader, worker, connect, send, transport, calls, tick: relay.tick };
}

test('Desktop alone settles expired bound leases, with backoff, without touching Done or unbound inboxes', async t => {
  const { c, state, id, worker, send, calls, tick } = fixture(t);
  const other = c.connect({ provider: 'codex', role: 'worker', sessionId: randomUUID(), sessionName: 'external' });
  const a = send(), b = send(other);
  await tick();
  c.receive(worker.owner);
  c.receive(other.owner);
  state.setMode(id, 'done');
  t.mock.timers.tick(c.policy.leaseMs + 1);
  await tick();
  assert.equal(c.get(a.id).status, 'inflight');
  state.setMode(id, 'active');
  await tick();
  assert.equal(c.get(a.id).status, 'pending');
  assert.equal(c.get(b.id).status, 'inflight');
  assert.equal(calls.length, 1);
  t.mock.timers.tick(c.policy.retryBaseMs);
  await tick();
  await tick();
  assert.equal(calls.length, 2);
  assert.match(calls[1].prompt, /--attempt 2/);
});

test('A priority change at queue time re-arms only the skipped notification',async t=>{
  const {send,c,leader,worker,transport,tick,state,id,calls}=fixture(t);
  const normal=send();
  const queue=transport.queue;
  transport.queue=(thread,prompt)=>{
    transport.queue=queue;
    c.tasks.command(leader.owner,{action:'create',key:'jump',priority:1,title:'urgent',body:'go',worker:worker.memberId});
    assert.equal(c.receive(worker.owner,normal.id,1),null);
    state.skippedNotification(id,c,thread,normal.id,1);
    return queue(thread,prompt);
  };
  await tick();
  await tick();
  const first=c.receive(worker.owner);
  assert.equal(first.subject,'urgent');
  c.reply(worker.owner,first.id,first.lease_token,{outcome:'completed',body:'done'});
  await tick();
  await tick();
  assert.equal(calls.filter(x=>x.prompt.includes(normal.id)).length,2);
  assert.equal(c.receive(worker.owner,normal.id,1).attempts,1);
});

test('A backlog cannot hide another inbox, even when the first wake is ambiguous', async t => {
  const { connect, send, transport, calls, tick } = fixture(t);
  const other = connect('worker');
  for (let i = 0; i < 105; i++) send();
  send(other);
  transport.queue = thread => { calls.push(thread); return false; };
  await tick();
  await tick();
  assert.equal(calls.length, 2);
  assert.ok(calls.includes(other.sessionId));
});

test('Known spawn failures back off, ambiguous results require explicit recovery', async t => {
  const { send, state, id, transport, tick, calls } = fixture(t);
  const msg = send();
  transport.queue = thread => { calls.push(thread); return calls.length === 1 ? 'not_started' : false; };
  await tick();
  await tick();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(60000);
  await tick();
  t.mock.timers.tick(60000);
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(state.receipt(id, msg.id, 0).queued, 'uncertain');
});

test('A missing executable retries at most three times, and unknown host state never dispatches', async t => {
  const { hub, id, state, c, worker, send, transport, tick } = fixture(t);
  const msg = send();
  const native = createWindowsDesktopTransport({codexBin:join(hub,'missing.exe')});
  transport.queue = native.queue;
  transport.presence = () => 'unknown';
  await tick();
  assert.equal(state.deliveryStatus(id,c).find(m=>m.member===worker.memberId).unknown,true);
  assert.equal(state.receipt(id,msg.id,0),undefined);
  transport.presence = () => 'loaded';
  await tick();
  assert.equal(state.receipt(id,msg.id,0).queued,'not_started');
  for (const delay of [5100,15100,60100,120000]) {
    t.mock.timers.tick(delay);
    await tick();
  }
  assert.equal(state.db.prepare('SELECT count(*) AS n FROM wake_history').get().n,3);
  assert.ok(state.deliveryStatus(id,c).find(m=>m.member===worker.memberId).review);
});

test('Queue acceptance without a claim becomes visible for review without automatic replay', async t => {
  const { state, id, c, worker, send, tick, calls } = fixture(t);
  send();
  await tick();
  const review = () => state.deliveryStatus(id,c).find(m=>m.member===worker.memberId).review;
  assert.equal(review(),false);
  t.mock.timers.tick(121000);
  await tick();
  assert.equal(review(),true);
  assert.equal(calls.length,1);
  c.receive(worker.owner);
  assert.equal(review(),false);
});

test('Web recovery requires same origin, a current pending head, and an unchanged receipt in Active', async t => {
  const { hub, id, state, c, send, transport, worker, tick } = fixture(t);
  const server = createWebServer({ hubRoot: hub, desktop: state });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = `${origin}/api/projects/${id}`;
  const first = send();
  transport.queue = () => false;
  await tick();
  const snapshot = await (await fetch(base + '/snapshot')).json();
  assert.ok(!JSON.stringify(snapshot).includes(worker.owner));
  const wake = snapshot.members.find(m => m.id === worker.memberId).desktop;
  assert.equal(wake.review, true);
  const retry = async (updated, from = origin) => (await fetch(
    `${base}/desktop/retry/${first.id}?attempt=0&updated=${updated}`,
    { method:'POST', headers:{ Origin:from } })).status;
  assert.equal(await retry(wake.updated, 'https://example.org'), 403);
  state.setMode(id, 'done');
  assert.equal(await retry(wake.updated), 409);
  state.setMode(id, 'active');
  assert.equal(await retry(wake.updated), 200);
  await tick();
  assert.equal(await retry(wake.updated), 409);
  c.receive(worker.owner);
  assert.equal(await retry(state.receipt(id, first.id, 0).updated), 409);
  assert.equal(state.db.prepare('SELECT count(*) AS n FROM wake_history').get().n, 1);
  assert.equal(c.messages().length, 1);
});

test('Done during asynchronous presence detection cancels the pending wake and overlapping ticks coalesce', async t => {
  const { state, id, transport, send, tick, calls } = fixture(t);
  const gate = Promise.withResolvers();
  transport.presence = () => gate.promise;
  send();
  const current = tick();
  assert.equal(tick(), current);
  state.setMode(id,'done');
  gate.resolve('unloaded');
  await current;
  assert.equal(calls.length, 0);
});

test('A slow host call does not delay renewal for another inbox', async t=>{
  const {c,state,id,worker,connect,send,transport,tick}=fixture(t);
  const gate=Promise.withResolvers();
  const binding=state.bound(id,worker.sessionId);
  observeRun(state,c,binding,worker.sessionId,{hook_event_name:'PreToolUse',turn_id:'active-turn'});
  const msg=c.receive(worker.owner,send().id);
  trackClaim(state,id,worker.sessionId,worker.owner,msg);
  send(connect('worker'));
  transport.presence=()=>gate.promise;
  const running=tick();
  try {
    t.mock.timers.tick(65000);
    assert.equal(tick(),running);
    assert.ok(c.get(msg.id).lease_until>msg.lease_until);
  } finally { gate.resolve('loaded'); await running; }
});

test('Packaged entry replays only identical completions and fences old attempts', t => {
  const { hub, id, worker, leader, send, c, state } = fixture(t);
  const build = fileURLToPath(new URL('../../scripts/build-desktop.mjs', import.meta.url));
  const result = spawnSync(process.execPath,[build,join(hub,'bundled marketplace')],{
    windowsHide:true, timeout:10000, encoding:'utf8',
  });
  assert.equal(result.status,0,result.stderr);
  const entry = join(JSON.parse(result.stdout).plugin,'desktop-entry.mjs');
  const run = (actor, action, ...args) => {
    const child = spawnSync(process.execPath, [entry, '--hub', hub, action, id, ...args], {
      env: { ...process.env, CODEX_THREAD_ID: actor.sessionId }, encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    assert.ifError(child.error);
    return child.status === 0 ? JSON.parse(child.stdout).result : JSON.parse(child.stderr.trim().split('\n').at(-1)).error.code;
  };
  const req = run(leader,'send',worker.memberId,'packaged-request','subject','body');
  const info = run(leader,'status');
  assert.equal(info.connected,true);
  assert.equal(info.queue.find(row=>row.recipient_member_id===worker.memberId).count,1);
  assert.equal(info.members.find(row=>row.id===worker.memberId).desktop.message,req.id);
  const claim = run(worker, 'claim', req.id, '--attempt','1');
  assert.equal(claim.senderMemberId, leader.memberId);
  assert.ok(claim.leaseUntil > 0 && claim.handlingDeadline >= claim.leaseUntil);
  assert.ok(!JSON.stringify(claim).includes(c.get(req.id).lease_token));
  const reply = (body, n) => run(worker, 'reply', req.id, 'completed', body, '--attempt', String(n));
  const first = reply('done', 1);
  assert.equal(first.replyTo, req.id);
  assert.equal(reply('done', 1).id, first.id);
  assert.equal(reply('changed', 1), 'IDEMPOTENCY_CONFLICT');
  assert.equal(run(leader, 'claim', first.id, '--attempt', '1').id, first.id);
  assert.equal(run(leader, 'claim', first.id, '--attempt', '1'), null);
  assert.equal(run(leader, 'ack', first.id).status, 'acked');
  assert.equal(run(leader, 'ack', first.id).status, 'acked');
  assert.equal(run(worker, 'ack', first.id), 'NO_CURRENT_CLAIM');
  assert.equal(c.messages().length, 2);
  const next = send();
  const original = c.receive(worker.owner);
  c.nack(worker.owner, next.id, original.lease_token, 'fixture');
  c.db.prepare('UPDATE messages SET available_at=0 WHERE id=?').run(next.id);
  assert.equal(run(worker, 'claim', next.id, '--attempt', '1'), null);
  assert.equal(run(worker, 'claim', next.id, '--attempt', '2').attempts, 2);
  assert.equal(run(worker, 'reply', next.id, 'completed', 'stale', '--attempt', '1'), 'ATTEMPT_CHANGED');
  assert.equal(run(worker, 'reply', next.id, 'completed', 'stale'), 'ATTEMPT_REQUIRED');
  assert.equal(c.get(next.id).status, 'inflight');
  assert.equal(run(worker,'reply',next.id,'completed','current','--attempt','2').replyTo,next.id);
  assert.equal(run(worker,'disconnect').disconnected,true);
  assert.equal(state.bound(id,worker.sessionId),undefined);
  assert.equal(c.get(next.id).status,'acked');
});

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
  await relay.tick();
  assert.deepEqual(calls,[]);
  assert.equal((await set('active','https://untrusted.example')).status,403);
  assert.equal((await set('active')).status,200);
  await relay.tick();
  otherState=new DesktopState(hub);
  otherRelay=startDesktopRelay({hub,state:otherState,transport,entry:'C:/desktop-entry.mjs',tickMs:0});
  await otherRelay.tick();
  assert.deepEqual(calls.map(call=>call.slice(0,2)),[['queue',worker.sessionId],['open',worker.sessionId]]);
  assert.ok(!calls[0][2].includes('DO-NOT-COPY-WIRE-BODY'));
  assert.equal(c.receive(worker.owner,'wrong-id'),null);
  const claim=c.receive(worker.owner,first.id);
  c.markRead(worker.owner,claim.id,claim.lease_token);
  const reply=c.reply(worker.owner,claim.id,claim.lease_token,{outcome:'completed',body:'finished'});
  await relay.tick();
  await otherRelay.tick();
  assert.deepEqual(calls.map(call=>call.slice(0,2)),[['queue',worker.sessionId],['open',worker.sessionId],['queue',leader.sessionId]]);
  const received=c.receive(leader.owner,reply.id);
  c.markRead(leader.owner,received.id,received.lease_token);
  assert.equal(c.ack(leader.owner,received.id,received.lease_token).reply_to,first.id);

  const inProgress=msg('in-progress');
  const work=c.receive(worker.owner,inProgress.id);
  const held=msg('still-pending');
  assert.equal((await set('done')).status,200);
  await relay.tick();
  assert.equal(c.get(held.id).status,'pending');
  assert.equal(c.get(work.id).status,'inflight');
  c.reply(worker.owner,work.id,work.lease_token,{outcome:'completed',body:'done does not interrupt'});
  await relay.tick();
  assert.equal(calls.length,3);
  assert.equal(c.get(work.id).status,'acked');
});

test('Restoring an archived Desktop worker requires a fresh Desktop binding before wake', async t => {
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
  await relay.tick();
  assert.deepEqual(wakes, []);
  channel.setWorkerArchived(worker.memberId, false);
  const reopened = channel.connect(config);
  assert.equal(reopened.memberId, worker.memberId);
  channel.send(leader.owner, { toSession: worker.memberId, kind: 'notice', key: 'restored', subject: 'Restored', body: 'Fixture' });
  await relay.tick();
  assert.deepEqual(wakes, []);
  state.bind(project.id, reopened.sessionId, reopened);
  await relay.tick();
  assert.deepEqual(wakes, [worker.sessionId]);
});
