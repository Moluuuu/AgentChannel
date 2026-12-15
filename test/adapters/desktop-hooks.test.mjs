import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Channel, POLICY } from '../../src/core/channel.mjs';
import { DesktopState } from '../../src/adapters/codex-desktop/relay.mjs';
import { trackClaim, observeRun, renewRuns, runtimeStatus } from '../../src/adapters/codex-desktop/runtime.mjs';
import { registerProject } from '../../src/core/registry.mjs';

function build(t, withHooks) {
  const root = mkdtempSync(join(tmpdir(), 'ac hook '));
  const home = join(root,'home');
  const market = join(root,'market');
  mkdirSync(home);
  t.after(() => rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const env = { ...process.env, CODEX_HOME:home, AGENT_CHANNEL_DESKTOP_DATA:root };
  const options = { env, cwd:root, windowsHide:true, timeout:15000, encoding:'utf8' };
  const script = fileURLToPath(new URL('../../scripts/build-desktop.mjs', import.meta.url));
  const output = spawnSync(process.execPath,[script,market,...(withHooks ? [] : ['--without-hooks'])],options);
  assert.equal(output.status,0,output.stderr);
  const { plugin } = JSON.parse(output.stdout);
  const manifest = JSON.parse(readFileSync(join(plugin,'.codex-plugin','plugin.json'),'utf8'));
  return { root, plugin, market, manifest, options };
}

test('Packaged Stop hook detects a missing result once and accepts the original late reply', t=>{
  const {root,plugin,manifest,options}=build(t,true);
  const {id}=registerProject(root,root);
  const c=new Channel(root);
  const state=new DesktopState(root);
  const thread=randomUUID(),turn=randomUUID();
  const call=(file,args,input)=>{
    const result=spawnSync(process.execPath,[join(plugin,file),...args],{
      ...options,input,env:{...options.env,CODEX_THREAD_ID:thread},
    });
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  const hook=(event,turnId=turn)=>{
    const command=manifest.hooks.hooks[event][0].hooks[0].command;
    const windows=process.platform==='win32';
    const result=spawnSync(windows?'pwsh.exe':'sh',windows
      ? ['-NoProfile','-NonInteractive','-Command',command] : ['-c',command],{
      ...options,env:{...options.env,PLUGIN_ROOT:plugin},
      input:JSON.stringify({session_id:thread,turn_id:turnId,hook_event_name:event}),
    });
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  try {
    const leader=c.connect({provider:'pi',role:'leader',sessionId:'leader',sessionName:'leader'});
    const worker=call('desktop-entry.mjs',['connect','worker',root]).result;
    state.setMode(id,'active');
    const msg=c.send(leader.owner,{toSession:worker.memberId,kind:'request',key:'missing',subject:'stop',body:'fixture'});
    hook('PreToolUse');
    hook('PostModelRequest');
    call('desktop-entry.mjs',['claim',id,msg.id,'--attempt','1']);
    hook('PostToolUse');
    assert.equal(hook('Stop').decision,'block');
    assert.deepEqual(hook('Stop'),{});
    assert.equal(c.get(msg.id).status,'inflight');
    hook('PreToolUse');
    call('desktop-entry.mjs',['reply',id,msg.id,'completed','ok','--attempt','1']);
    hook('PostToolUse');
    assert.deepEqual(hook('Stop'),{});
    assert.deepEqual(state.db.prepare('SELECT event FROM desktop_events ORDER BY seq').all().map(x=>x.event),
      ['tracking','missing','completed']);
    const task=input=>c.tasks.command(leader.owner,input);
    const job=task({action:'create',worker:worker.memberId,key:'stop',title:'stop',body:'before'});
    hook('PreToolUse');
    call('desktop-entry.mjs',['claim',id,job.message,'--attempt','1']);
    const {message,revision,attempt}=task({action:'show',id:job.id});
    task({action:'correct',id:job.id,message,revision,attempt,reason:'new plan'});
    assert.deepEqual(hook('PreToolUse',randomUUID()),{});
    assert.deepEqual(hook('Stop',randomUUID()),{});
    assert.equal(hook('PreToolUse').hookSpecificOutput.permissionDecision,'deny');
    assert.match(hook('PostToolUse').hookSpecificOutput.additionalContext,/correct/);
    assert.equal(c.get(message).status,'inflight');
    assert.equal(hook('Stop').continue,false);
    assert.deepEqual(hook('Stop'),{});
    assert.equal(state.db.prepare('SELECT phase FROM desktop_run').get().phase,'yielded');
    assert.equal(c.get(message).status,'superseded');
    assert.match(c.get(task({action:'show',id:job.id}).message).body,/new plan/);
  } finally { state.close(); c.close(); }
});

test('Basic Desktop build explicitly excludes lifecycle hooks', t => {
  assert.equal(build(t,false).manifest.hooks,undefined);
});

test('Opt-in hook records only bound Active main-session metadata, never the prompt or queue state', t => {
  const { root, plugin, options } = build(t,true);
  const { id } = registerProject(root,root);
  const c = new Channel(root);
  const state = new DesktopState(root);
  try {
    const thread = randomUUID();
    const endpoint = c.connect({provider:'codex',role:'worker',sessionId:thread,sessionName:'worker'});
    state.bind(id,thread,endpoint);
    const before = c.events();
    const observe = (overrides = {}) => {
      const input = JSON.stringify({hook_event_name:'PostToolUse',session_id:thread,model:'test-model',
        turn_id:'private-turn',tool_response:'private-content',...overrides});
      const out = spawnSync(process.execPath,[join(plugin,'desktop-hook.mjs')],{...options,input});
      assert.equal(out.status,0,out.stderr);
      assert.deepEqual(JSON.parse(out.stdout),{});
      return state.db.prepare('SELECT * FROM desktop_activity').all();
    };
    assert.deepEqual(observe(),[]);
    state.setMode(id,'active');
    assert.deepEqual(observe({agent_id:'nested'}),[]);
    assert.deepEqual(observe({session_id:randomUUID()}),[]);
    const [observed] = observe();
    assert.equal(observed.model,'test-model');
    assert.ok(!JSON.stringify(observed).includes('private-'));
    assert.equal(state.deliveryStatus(id,c)[0].activity.event,'PostToolUse');
    assert.deepEqual(before,c.events());
    c.disconnect(endpoint.owner);
    assert.equal(observe({hook_event_name:'Stop'})[0].event,'PostToolUse');
  } finally { c.close(); state.close(); }
});

function runtime(t) {
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const root = mkdtempSync(join(tmpdir(),'ac-renew-'));
  const {id} = registerProject(root,root);
  const state = new DesktopState(root);
  const c = new Channel(root,{policy:{...POLICY,maxHandlingMs:180000}});
  t.after(()=>{c.close();state.close();rmSync(root,{recursive:true,force:true});});
  const thread=randomUUID(), turn=randomUUID();
  const worker=c.connect({provider:'codex',sessionId:thread,role:'worker',sessionName:'test'});
  const leader=c.connect({provider:'pi',sessionId:'pi',role:'leader',sessionName:'test'});
  state.bind(id,thread,worker);
  state.setMode(id,'active');
  const binding=state.bound(id,thread);
  const hook=(event,turn_id=turn,extra={})=>observeRun(state,c,binding,thread,{hook_event_name:event,turn_id,...extra});
  const request=c.send(leader.owner,{kind:'request',toSession:worker.memberId,key:'runtime',subject:'subject',body:'fixture'});
  hook('PreToolUse');
  const claim = c.receive(worker.owner,request.id);
  trackClaim(state,id,thread,worker.owner,claim);
  const check=()=>runtimeStatus(state,c,id,{thread,owner:worker.owner});
  return {c,worker,leader,state,id,hook,claim,check,renew:()=>renewRuns(state,id,c),read:()=>c.get(request.id)};
}

test('Fresh matching activity keeps the original claim beyond its first deadline, without changing its attempt',t=>{
  const {hook,claim,check,renew,read} = runtime(t);
  for (let i=0;i<5;i++){
    t.mock.timers.tick(65000);
    hook('PostToolUse');
    renew();
  }
  assert.ok(Date.now()>claim.handling_deadline);
  assert.ok(read().lease_until>Date.now());
  assert.equal(read().lease_token,claim.lease_token);
  assert.equal(check().execution.phase,'running');
  assert.equal(read().attempts,1);
  t.mock.timers.tick(95000);
  const before=read().lease_until;
  renew();
  assert.equal(read().lease_until,before);
  assert.equal(check().execution.phase,'unknown');
});

test('Stop asks for a missing result once, never creates a reply and cannot prolong the delivery',t=>{
  const {c,hook,check,claim,renew,read}=runtime(t);
  assert.equal(hook('Stop',randomUUID()),undefined);
  const first=hook('Stop');
  assert.equal(first.decision,'block');
  assert.ok(first.reason.includes(claim.id));
  assert.equal(hook('Stop'),undefined);
  assert.equal(check().execution.phase,'missing');
  t.mock.timers.tick(65000);
  renew();
  assert.equal(read().lease_until,claim.lease_until);
  assert.equal(c.messages().length,1);
});

test('A missing ACK on a reply only asks for ACK, without sending another response',t=>{
  const {c,worker,leader,state,id,hook,claim}=runtime(t);
  const sent=c.send(worker.owner,{kind:'request',toSession:leader.memberId,key:'outbound',subject:'echo',body:'fixture'});
  const received=c.receive(leader.owner,sent.id);
  const reply=c.reply(leader.owner,sent.id,received.lease_token,{outcome:'completed',body:'ok'});
  c.reply(worker.owner,claim.id,claim.lease_token,{outcome:'completed',body:'done'});
  hook('PostModelRequest');
  const answer=c.receive(worker.owner,reply.id);
  trackClaim(state,id,worker.sessionId,worker.owner,answer);
  c.markRead(worker.owner,answer.id,answer.lease_token);
  assert.match(hook('Stop').reason,/ack after reading/);
  c.ack(worker.owner,answer.id,answer.lease_token);
  assert.equal(hook('Stop'),undefined);
  assert.equal(c.messages().filter(m=>m.reply_to===sent.id).length,1);
});

test('Completed and interrupted work never prompts for a second action',t=>{
  const {c,hook,claim,worker,check}=runtime(t);
  c.reply(worker.owner,claim.id,claim.lease_token,{outcome:'completed',body:'evidence'});
  assert.equal(hook('Stop'),undefined);
  assert.equal(check().execution.phase,'completed');
});

test('A lost final hook leaves no running attempt after an acknowledged reply',t=>{
  const {c,worker,state,claim,renew}=runtime(t);
  c.reply(worker.owner,claim.id,claim.lease_token,{outcome:'completed',body:'evidence'});
  renew();
  renew();
  assert.deepEqual(state.db.prepare('SELECT event FROM desktop_events').all().map(x=>x.event),['tracking','completed']);
});

test('Other turns, interruption, Done and superseded attempts cannot renew an old claim',t=>{
  const {state,id,c,worker,hook,renew,claim,read,check}=runtime(t);
  t.mock.timers.tick(65000);
  state.setMode(id,'done');
  renew();
  assert.equal(read().lease_until,claim.lease_until);
  state.setMode(id,'active');
  hook('PreToolUse',randomUUID());
  renew();
  assert.equal(read().lease_until,claim.lease_until);
  hook('Interrupt');
  assert.equal(check().execution.phase,'interrupted');
  assert.equal(hook('Stop'),undefined);
  c.nack(worker.owner,claim.id,claim.lease_token,'retry');
  t.mock.timers.tick(1100);
  const next=c.receive(worker.owner,claim.id);
  t.mock.timers.tick(65000);
  hook('PostToolUse');
  renew();
  assert.equal(read().lease_until,next.lease_until);
});

const bin = process.env.AGENT_CHANNEL_TEST_CODEX_BIN;
test('Native Codex discovers the bundled plugin hooks without trusting or running them', {
  skip: !bin, timeout:45000,
}, t => {
  const { market, options } = build(t,true);
  for (const args of [['plugin','marketplace','add',market],['plugin','add','agent-channel-desktop@agent-channel-local','--json']]) {
    const result = spawnSync(bin,args,options);
    assert.ifError(result.error);
    assert.equal(result.status,0,'Isolated Codex plugin installation failed');
  }
  const script=fileURLToPath(new URL('../../src/adapters/codex-desktop/entry.mjs',import.meta.url));
  const result=spawnSync(process.execPath,[script,'hooks'],{
    ...options, env:{...options.env,AGENT_CHANNEL_TEST_CODEX_BIN:bin,AGENT_CHANNEL_CODEX_BIN:bin,AGENT_CHANNEL_PLUGIN_ENTRY:''},
  });
  assert.equal(result.status,0,result.stderr);
  const {events,lastObserved}=JSON.parse(result.stdout).result;
  assert.equal(lastObserved,null);
  assert.deepEqual(events.map(h=>h.eventName).sort(),
    ['interrupt','postModelRequest','postToolUse','preModelRequest','preToolUse','sessionEnd','sessionStart','stop','userPromptSubmit']);
  assert.ok(events.every(h=>h.trustStatus && typeof h.enabled==='boolean'));
});
