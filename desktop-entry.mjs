#!/usr/bin/env node
import { spawn,spawnSync } from 'node:child_process';
import { mkdirSync,realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Channel,ChannelError } from './channel.mjs';
import { registerProject } from './project-registry.mjs';
import { DesktopState,createWindowsDesktopTransport,defaultDesktopHub,resolveDesktopProject,startDesktopRelay,threadUuid } from './desktop-relay.mjs';
import { startWebServer } from './web.mjs';

const here=fileURLToPath(import.meta.url);
const argv=process.argv.slice(2);
const explicitHub=argv[0]==='--hub' ? argv.splice(0,2)[1] : null;
const hub=explicitHub??defaultDesktopHub();
const port=Number(process.env.AGENT_CHANNEL_DESKTOP_PORT ?? 4176);
const url=`http://127.0.0.1:${port}`;
const [action,...a]=argv;
const thread=process.env.CODEX_THREAD_ID?.toLowerCase();
const validMessage=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const safe=m=>m&&({id:m.id,kind:m.kind,status:m.status,attempts:m.attempts,subject:m.subject,body:m.body,
  replyTo:m.reply_to,readAt:m.read_at,ackedAt:m.acked_at,outcome:m.outcome});
const output=result=>console.log(JSON.stringify({ok:true,result}));
const fault=(code,message)=>new ChannelError(code,message);

async function serve(state) {
  if(process.platform!=='win32')throw fault('WINDOWS_REQUIRED','Desktop wake currently requires Windows.');
  const pwshBin=process.env.AGENT_CHANNEL_PWSH_BIN ?? 'pwsh.exe';
  const discovery=process.env.AGENT_CHANNEL_CODEX_BIN ? null : spawnSync(pwshBin,[
    '-NoProfile','-NonInteractive','-Command','(Get-Command codex.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source',
  ],{windowsHide:true,encoding:'utf8',timeout:10000});
  const codexBin=process.env.AGENT_CHANNEL_CODEX_BIN ?? discovery?.stdout?.trim();
  if(!codexBin||!isAbsolute(codexBin))throw fault('CODEX_BINARY_NOT_FOUND','The Codex desktop executable could not be resolved.');
  const codexHome=realpathSync(process.env.CODEX_HOME ?? `${process.env.USERPROFILE}/.codex`);
  const transport=createWindowsDesktopTransport({codexHome,codexBin,pwshBin});
  const {server}=await startWebServer({hubRoot:hub,port,desktop:state});
  const relay=startDesktopRelay({hub,state,transport,entry:here});
  try {
    output({url,delivery:'desktop-relay'});
    await new Promise(resolve=>{
      const stop=()=>server.close();
      process.once('SIGINT',stop);
      process.once('SIGTERM',stop);
      server.once('close',resolve);
    });
  } finally {relay.close();}
}

let state,c;
try {
  if(!action||action==='help'){
    output({commands:['start','serve','connect <leader|worker> <absolute-root>','status <project-id>',
      'send <project-id> <member-id> <dedup-key> <subject> <body>',
      'claim <project-id> <message-id>','reply <project-id> <message-id> <completed|blocked|failed> <body>',
      'ack <project-id> <message-id>','renew <project-id> <message-id>','disconnect <project-id>',
      'worker-diagnose <project-id> <member-id>',
      'worker-release <project-id> <member-id> <connection-id> <reason>',
      'worker-request-disconnect <project-id> <member-id> <connection-id> <reason>']});
  } else if(action==='start'){
    if(!Number.isInteger(port)||port<1||port>65535)throw fault('INVALID_PORT','Invalid local dashboard port.');
    const active=async()=>{
      try {const x=await fetch(url+'/api/projects',{signal:AbortSignal.timeout(750)});return (await x.json()).desktopControl===true;}
      catch{return false;}
    };
    if(!(await active())){
      const child=spawn(process.execPath,[here,'--hub',hub,'serve'],{windowsHide:true,detached:true,stdio:'ignore'});
      // A detached service is verified by its HTTP endpoint, not the spawn receipt.
      let failure;
      child.once('error',error=>{failure=error;});
      child.unref();
      for(let i=0;i<20;i++){
        await new Promise(r=>setTimeout(r,200));
        if(failure)throw failure;
        if(await active())break;
      }
    }
    if(!(await active()))throw fault('DESKTOP_SERVICE_NOT_READY','Start failed; run the bundled entry with serve to see the error.');
    output({url});
  } else {
    mkdirSync(hub,{recursive:true});
    state=new DesktopState(hub);
    if(action==='serve')await serve(state);
    else {
      if(!threadUuid.test(thread??''))throw fault('THREAD_ID_UNAVAILABLE','Run this command inside the target Codex App conversation.');
      if(action==='connect'){
        const [role,path]=a;
        if(!['leader','worker'].includes(role)||!path||!isAbsolute(path)||a.length!==2)
          throw fault('INVALID_INPUT','connect <leader|worker> <absolute-project-root>');
        const p=registerProject(hub,path);
        c=new Channel(p.root);
        const existing=state.bound(p.id,thread);
        const member=c.status().members.find(m=>m.id===existing?.member);
        if(member&&!member.released){
          if(member.role!==role)throw fault('ROLE_CHANGE_REQUIRED','Reconnect cannot change a registered role.');
          c.heartbeat(existing.owner);
          output({projectId:p.id,root:p.root,memberId:member.id,sessionId:thread,role,url,mode:state.mode(p.id)});
        } else {
          const x=c.connect({provider:'codex',role,sessionId:thread,sessionName:`Codex ${thread.slice(-8)}`});
          state.bind(p.id,thread,x);
          output({projectId:p.id,root:p.root,memberId:x.memberId,sessionId:thread,role,url,mode:state.mode(p.id)});
        }
      }else{
        const [id,...args]=a;
        const p=resolveDesktopProject(hub,id);
        const bind=state.bound(p.id,thread);
        if(!bind)throw fault('NOT_CONNECTED','This conversation is not bound to the selected project.');
        c=new Channel(p.root);
        const owner=bind.owner;
        if(action==='status') {
          const members=c.status().members;
          const member=members.find(m=>m.id===bind.member);
          if(!member)throw fault('NOT_CONNECTED','This conversation is no longer registered in the project.');
          output({projectId:id,root:p.root,mode:state.mode(id),memberId:bind.member,archivedAt:member.archived_at,
            members:members.filter(m=>m.archived_at===null).map(m=>({id:m.id,role:m.role,provider:m.provider,name:m.session_name}))});
        }
        else if(action==='disconnect')output(c.disconnect(owner));
        else if(['worker-diagnose','worker-release','worker-request-disconnect'].includes(action)){
          const [memberId,connectionId,reason]=args;
          if(args.length!==(action==='worker-diagnose'?1:3))
            throw fault('INVALID_INPUT','Expected member ID and, for a change, the diagnosed connection ID and reason.');
          output(c.workerConnection(owner,{action:action.slice('worker-'.length),memberId,connectionId,reason}));
        }
        else if(action==='send'){
          const [toSession,key,subject,body]=args;
          if(args.length!==4)throw fault('INVALID_INPUT','send <project> <member> <key> <subject> <body>');
          output(safe(c.send(owner,{toSession,key,subject,body,kind:'request'})));
        }else if(['claim','reply','ack','renew'].includes(action)){
          const [msg,outcome,body]=args;
          if(!validMessage.test(msg??'')||args.length!==(action==='reply'?3:1))throw fault('INVALID_INPUT','The exact message ID is required.');
          if(action==='claim'){
            const x=c.recover(owner,msg)??c.receive(owner,msg);
            output(x?safe(c.markRead(owner,x.id,x.lease_token)):null);
          }else{
            const x=c.recover(owner,msg);
            if(!x)throw fault('NO_CURRENT_CLAIM','No valid lease for this message in this conversation.');
            if(action==='reply')output(safe(c.reply(owner,x.id,x.lease_token,{outcome,body})));
            else if(action==='ack')output(safe(c.ack(owner,x.id,x.lease_token)));
            else output(c.renew(owner,x.id,x.lease_token));
          }
        }else throw fault('INVALID_COMMAND','Run the bundled entry with help.');
      }
    }
  }
} catch(e) {
  console.error(JSON.stringify({ok:false,error:{code:e.code??'DESKTOP_FAILED',message:e.message,details:e.details}}));
  process.exitCode=1;
} finally {c?.close();state?.close();}
