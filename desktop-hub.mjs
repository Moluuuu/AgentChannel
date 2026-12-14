import { fork, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { ChannelError } from './channel.mjs';
import { DesktopState, createWindowsDesktopTransport, startDesktopRelay } from './desktop-relay.mjs';
import { startWebServer } from './web.mjs';

const here = fileURLToPath(import.meta.url);
const entry = fileURLToPath(new URL('./desktop-entry.mjs',import.meta.url));
const version = JSON.parse(readFileSync(new URL('./package.json',import.meta.url),'utf8')).version;
const digest = createHash('sha256');
for (const name of ['desktop-hub.mjs','desktop-entry.mjs','desktop-relay.mjs','desktop-runtime.mjs',
  'channel.mjs','tasks.mjs','maintenance.mjs','login.mjs','project-registry.mjs','web.mjs','desktop-thread-state.ps1',
  'web-assets.mjs','config.json'])
  digest.update(readFileSync(new URL(name,import.meta.url)));
if (existsSync(new URL('./desktop-hook.mjs',import.meta.url))) digest.update(readFileSync(new URL('./desktop-hook.mjs',import.meta.url)));
export const build = digest.digest('hex').slice(0,16);
const runtimePath = hub => join(hub,'.agent-channel','hub.sqlite');

export function health(hub) {
  const path = runtimePath(hub);
  if (!existsSync(path)) return {status:'stopped'};
  const db = new DatabaseSync(path,{readOnly:true,timeout:1000});
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='service'").get())
      return {status:'starting'};
    const row = db.prepare('SELECT * FROM service WHERE slot=1').get();
    if (!row) return {status:'stopped'};
    const data = JSON.parse(row.info);
    const status = data.status==='stopped' ? 'stopped' : row.stop ? 'stopping' :
      Date.now()-row.at>6000 ? 'stale' : data.status;
    return {...data,status,updated:row.at,instance:row.instance};
  } finally { db.close(); }
}

function binaries() {
  const pwshBin = process.env.AGENT_CHANNEL_PWSH_BIN ?? 'pwsh.exe';
  const codexBin = process.env.AGENT_CHANNEL_CODEX_BIN ?? spawnSync(pwshBin,[
    '-NoProfile','-NonInteractive','-Command',
    '(Get-Command codex.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source',
  ],{windowsHide:true,encoding:'utf8',timeout:10000}).stdout?.trim();
  if (!codexBin || !isAbsolute(codexBin) || !existsSync(codexBin))
    throw new ChannelError('CODEX_BINARY_NOT_FOUND','Cannot resolve Codex executable');
  return {codexBin,pwshBin};
}

// Discovery only. No thread is opened and the host's review settings are never modified.
async function hookStatus(hub) {
  const {codexBin}=binaries();
  const child=spawn(codexBin,['app-server','--stdio'],{windowsHide:true,stdio:['pipe','pipe','ignore']});
  let failure;
  child.on('error',error=>{failure=error;});
  child.stdin.on('error',error=>{failure=error;});
  const lines=createInterface({input:child.stdout});
  const send=frame=>child.stdin.write(JSON.stringify(frame)+'\n');
  const timer=setTimeout(()=>child.kill(),12000);
  try {
    send({id:1,method:'initialize',params:{clientInfo:{name:'agent_channel',version},capabilities:{experimentalApi:true}}});
    for await (const line of lines) {
      const frame=JSON.parse(line);
      if (frame.error) throw new ChannelError('HOOK_DISCOVERY_FAILED','Codex rejected hook discovery.');
      if (frame.id===1) {
        send({method:'initialized'});
        send({id:2,method:'hooks/list',params:{cwds:[process.cwd()]}});
      } else if (frame.id===2) {
        const manifest=join(dirname(deliveryEntry()),'.codex-plugin','plugin.json');
        const events=frame.result.data.flatMap(x=>x.hooks)
          .filter(h=>h.source==='plugin' && (existsSync(manifest)
            ? h.sourcePath===manifest : h.pluginId==='agent-channel-desktop@agent-channel-local'))
          .map(({eventName,enabled,trustStatus})=>({eventName,enabled,trustStatus}));
        const file=join(hub,'.agent-channel','desktop-relay.sqlite');
        let lastObserved=null;
        if (existsSync(file)) {
          const db=new DatabaseSync(file,{readOnly:true,timeout:1000});
          try {
            if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='desktop_activity'").get())
              lastObserved=db.prepare('SELECT max(observed) AS at FROM desktop_activity').get().at;
          } finally { db.close(); }
        }
        return {cwd:process.cwd(),events,lastObserved};
      }
    }
    throw failure??new ChannelError('HOOK_DISCOVERY_FAILED','No hooks/list response from Codex.');
  } finally {
    clearTimeout(timer);
    child.stdin.end();
    child.kill();
  }
}

function deliveryEntry() {
  const configured = process.env.AGENT_CHANNEL_PLUGIN_ENTRY;
  if (!configured) return entry;
  const home = process.env.CODEX_HOME ?? `${process.env.USERPROFILE}/.codex`;
  const cache = realpathSync(join(home,'plugins','cache'));
  const path = realpathSync(configured);
  const local = relative(cache,path);
  if (isAbsolute(local) || local.startsWith('..'+sep) || !local.endsWith(sep+'desktop-entry.mjs'))
    throw new ChannelError('INVALID_PLUGIN_ENTRY','Expected the installed plugin entry.');
  return path;
}

async function unit(kind,hub,port) {
  let closed = false, service, server, lastError;
  const state = new DesktopState(hub);
  const shutdown = async () => {
    if (closed) return;
    closed = true;
    if (server) {
      server.endStreams();
      await new Promise(resolve=>server.close(resolve));
    }
    await service?.close();
    state.close();
    if (process.connected) process.disconnect();
  };
  process.once('disconnect',shutdown);
  process.on('message',value=>{ if (value==='stop') void shutdown(); });
  if (kind==='web') {
    ({server} = await startWebServer({hubRoot:hub,port,desktop:state,health:()=>health(hub)}));
  } else {
    const codexHome = realpathSync(process.env.CODEX_HOME ?? `${process.env.USERPROFILE}/.codex`);
    service = startDesktopRelay({hub, state, transport:createWindowsDesktopTransport({...binaries(),codexHome}),entry:deliveryEntry(),
      onError:error=>{lastError={code:error.code??'RELAY_ERROR',at:Date.now()};}});
  }
  const report = () => {
    if (!closed && process.connected) process.send({ready:true,lastError});
  };
  report();
  setInterval(report,1000).unref();
}

export async function serveHub(hub,port) {
  const dir = join(hub,'.agent-channel');
  mkdirSync(dir,{recursive:true});
  // The OS releases the SQLite write lock on exit, including abnormal termination.
  const lock = new DatabaseSync(join(dir,'hub-lock.sqlite'));
  try { lock.exec('BEGIN IMMEDIATE'); }
  catch (error) {
    lock.close();
    if (error.errcode===5) throw new ChannelError('HUB_RUNNING','This hub already has a service.');
    throw error;
  }
  const db = new DatabaseSync(runtimePath(hub),{timeout:2000});
  const instance = randomUUID();
  const units = {web:{restarts:0},relay:{restarts:0}};
  const children = new Map();
  const finished = Promise.withResolvers();
  let stopping = false;
  let startupError;
  function info(status) {
    return JSON.stringify({status,version,build,pid:process.pid,port,units});
  }
  function launch(kind) {
    if (stopping) return;
    const item = units[kind];
    const child = fork(here,['unit',kind,hub,String(port)],{
      windowsHide:true,stdio:['ignore','ignore','ignore','ipc'],execArgv:[],
    });
    children.set(kind,child);
    item.pid = child.pid;
    item.ready = false;
    item.since = Date.now();
    child.on('message',message=>{
      if (children.get(kind)!==child) return;
      item.ready = message.ready;
      item.lastError = message.lastError;
      item.heartbeat = Date.now();
      if (kind==='web' && !units.relay.since) {
        if (item.ready) launch('relay');
        else if (item.lastError) {
          startupError = new ChannelError(item.lastError.code,'Web could not start. Relay was not launched.');
          stop();
        }
      }
    });
    child.on('error',error=>{item.lastError={code:error.code,at:Date.now()};});
    child.once('close',()=>{
      children.delete(kind);
      item.pid = null;
      item.ready = false;
      if (stopping) return;
      item.restarts++;
      item.failures = Date.now()-item.since>30000 ? 0 : (item.failures??0)+1;
      setTimeout(()=>launch(kind),Math.min(15000,250*2**Math.min(item.failures,6))).unref();
    });
  }
  const stop = () => { stopping=true; finished.resolve(); };
  let timer;
  try {
    db.exec('CREATE TABLE IF NOT EXISTS service(slot INTEGER PRIMARY KEY,instance TEXT,at INTEGER,stop INTEGER,info TEXT)');
    db.prepare('INSERT OR REPLACE INTO service VALUES (1,?,?,0,?)').run(instance,Date.now(),info('starting'));
    // The requested port may still belong to an older installation.
    launch('web');
    process.once('SIGINT',stop);
    process.once('SIGTERM',stop);
    timer = setInterval(()=>{
      const ready = Object.values(units).every(x=>x.ready && Date.now()-x.heartbeat<5000);
      const result = db.prepare('UPDATE service SET at=?,info=? WHERE instance=? AND stop=0')
        .run(Date.now(),info(ready?'running':'degraded'),instance);
      if (!result.changes) stop();
    },500);
    await finished.promise;
    if (startupError) throw startupError;
  } finally {
    stopping = true;
    clearInterval(timer);
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
    await Promise.all([...children.values()].map(child=>new Promise(resolve=>{
      const force = setTimeout(()=>child.kill(),15000);
      child.once('close',()=>{clearTimeout(force);resolve();});
      if (child.connected) child.send('stop');
    })));
    db.prepare('UPDATE service SET info=?,at=? WHERE instance=?').run(info('stopped'),Date.now(),instance);
    db.close();
    lock.close();
  }
}

async function guardHub(hub,port) {
  let failures=0;
  for (;;) {
    const since=Date.now();
    const child=spawn(process.execPath,[entry,'--hub',hub,'serve'],{
      windowsHide:true,stdio:'ignore',env:{...process.env,AGENT_CHANNEL_DESKTOP_PORT:String(port)},
    });
    const result=await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('close',resolve);
    });
    if (result===0) return;
    const last=health(hub);
    // Never relaunch a failed start, a stopped service or another installation.
    if (last.pid!==child.pid || last.status==='stopped') return;
    if (Date.now()-since>60000) failures=0;
    if (++failures>3) return;
    if (last.status!=='stopping') await delay(1000*2**(failures-1));
    const current=health(hub);
    if (current.instance!==last.instance || current.status==='stopped') return;
    if (current.status==='stopping') {
      const db=new DatabaseSync(runtimePath(hub),{timeout:1000});
      try {
        db.prepare(`UPDATE service SET info=json_set(info,'$.status','stopped'),at=?
          WHERE instance=? AND stop=1`).run(Date.now(),current.instance);
      } finally { db.close(); }
      return;
    }
  }
}

export async function hubCommand(action,hub,port) {
  if (!isAbsolute(hub) || !Number.isInteger(port) || port<1 || port>65535)
    throw new ChannelError('INVALID_INPUT','Expected an absolute hub directory and a valid port.');
  if (action==='serve') return serveHub(hub,port);
  if (action==='hooks') return hookStatus(hub);
  const before = health(hub);
  if (action==='health') return before;
  if (action==='stop') {
    if (['stopped','stale'].includes(before.status)) return before;
    const db = new DatabaseSync(runtimePath(hub),{timeout:1000});
    try { db.prepare('UPDATE service SET stop=1 WHERE instance=?').run(before.instance); }
    finally { db.close(); }
    for (let i=0;i<90;i++) {
      await delay(200);
      const current = health(hub);
      if (current.instance!==before.instance || current.status==='stopped') return current;
    }
    throw new ChannelError('HUB_STOP_TIMEOUT','Hub shutdown is unconfirmed.');
  }
  if (['stale','stopped'].includes(before.status)) {
    const child = spawn(process.execPath,[here,'guard',hub,String(port)],{
      windowsHide:true,detached:true,stdio:'ignore',
    });
    let failure;
    child.once('error',error=>{failure=error;});
    child.unref();
    await delay(200);
    if (failure) throw failure;
  }
  for (let i=0;i<65;i++) {
    const current = health(hub);
    if (current.status==='stopped' && current.instance!==before.instance && current.units.web.lastError)
      throw new ChannelError(current.units.web.lastError.code,'Web could not start. Relay was not launched.');
    if (current.status==='running') {
      if (current.port!==port || current.build!==build || current.version!==version)
        throw new ChannelError('HUB_MISMATCH','A different service build or port is running. Inspect health before switching.');
      return {...current,url:`http://127.0.0.1:${port}`};
    }
    await delay(200);
  }
  throw new ChannelError('HUB_NOT_READY','Inspect health for Web and relay readiness.',health(hub));
}

if (process.argv[1]===here && process.argv[2]==='guard') {
  await guardHub(process.argv[3],Number(process.argv[4]));
}

if (process.argv[1]===here && process.argv[2]==='unit' && process.send) {
  try { await unit(process.argv[3],process.argv[4],Number(process.argv[5])); }
  catch (error) {
    process.send({ready:false,lastError:{code:error.code??'UNIT_START_FAILED',at:Date.now()}},()=>process.exit(1));
  }
}
