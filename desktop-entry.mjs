#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { Channel,ChannelError } from './channel.mjs';
import { registerProject } from './project-registry.mjs';
import { DesktopState,defaultDesktopHub,resolveDesktopProject,threadUuid } from './desktop-relay.mjs';
import { trackClaim } from './desktop-runtime.mjs';
import { release,diagnose,migrate } from './maintenance.mjs';

const argv=process.argv.slice(2);
const explicitHub=argv[0]==='--hub' ? argv.splice(0,2)[1] : null;
const hub=explicitHub??defaultDesktopHub();
const port=Number(argv[0]==='--port'?argv.splice(0,2)[1]:process.env.AGENT_CHANNEL_DESKTOP_PORT ?? 4176);
const url=`http://127.0.0.1:${port}`;
const [action,...a]=argv;
const thread=process.env.CODEX_THREAD_ID?.toLowerCase();
const validMessage=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const safe=m=>m&&({id:m.id,kind:m.kind,status:m.status,attempts:m.attempts,subject:m.subject,body:m.body,
  sender:m.sender,senderMemberId:m.sender_member_id,senderRole:m.sender_role,taskId:m.task_id,
  leaseUntil:m.status==='inflight'?m.lease_until:null,handlingDeadline:m.handling_deadline,expiresAt:m.expires_at,
  replyTo:m.reply_to,readAt:m.read_at,ackedAt:m.acked_at,outcome:m.outcome});
const output=result=>console.log(JSON.stringify({ok:true,result}));
const fault=(code,message)=>new ChannelError(code,message);


let state,c;
try {
  if(!action||action==='help'){
    output({commands:['start','serve','health','hooks','stop','connect <leader|worker> --project <absolute-root>','status <project-id>',
      'version','doctor [--project <root>]','upgrade --project <root>','rollback --project <root> <backup>',
      'login plan|status|enable|disable',
      'send <project-id> <member-id> <dedup-key> <subject> <body>',
      'task <project-id> <JSON>','broadcast <project-id> <key> <subject> <body>',
      'claim <project-id> <message-id> [--attempt N]','reply <project-id> <message-id> <completed|blocked|failed> <body> [--attempt N]',
      'ack <project-id> <message-id> [--attempt N]','renew <project-id> <message-id> [--attempt N]','disconnect <project-id>',
      'worker-diagnose <project-id> <member-id>',
      'worker-release <project-id> <member-id> <connection-id> <reason>',
      'worker-request-disconnect <project-id> <member-id> <connection-id> <reason>']});
  } else if(action==='version') output(release);
  else if(action==='login'){
    const {login}=await import('./login.mjs');
    output(login(a[0],hub,port));
  } else if(['upgrade','rollback'].includes(action)){
    if(a[0]!=='--project'||a.length!==(action==='upgrade'?2:3)) throw fault('INVALID_INPUT','Use --project <root> and supply backup only for rollback.');
    output(migrate(action,a[1],a[2]));
  } else if(action==='doctor'){
    if(a.length && (a[0]!=='--project'||a.length!==2)) throw fault('INVALID_INPUT','doctor [--project <root>]');
    const {health,build,hubCommand}=await import('./desktop-hub.mjs');
    const service=health(hub);
    const hooks=await hubCommand('hooks',hub,port).catch(error=>({error:error.code??'UNAVAILABLE'}));
    output({...release,build,service,matched:service.status==='running' && service.build===build && service.port===port,
      hooks,project:a.length?diagnose(a[1]):null});
  } else if(['start','serve','health','hooks','stop'].includes(action)){
    const {hubCommand}=await import('./desktop-hub.mjs');
    output(await hubCommand(action,hub,port));
  } else {
    mkdirSync(hub,{recursive:true});
    state=new DesktopState(hub);
    {
      if(!threadUuid.test(thread??''))throw fault('THREAD_ID_UNAVAILABLE','Run this command inside the target Codex App conversation.');
      if(action==='connect'){
        if(a[1]==='--project') a.splice(1,1);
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
          const { members,queue }=c.status();
          const member=members.find(m=>m.id===bind.member);
          if(!member)throw fault('NOT_CONNECTED','This conversation is no longer registered in the project.');
          const delivery=new Map(state.deliveryStatus(id,c).map(row=>[row.member,row]));
          output({projectId:id,root:p.root,mode:state.mode(id),memberId:bind.member,archivedAt:member.archived_at,
            connected:delivery.has(bind.member),queue,tasks:member.role==='leader'?c.tasks.overview():undefined,
            members:members.filter(m=>m.archived_at===null).map(m=>({
              id:m.id,role:m.role,provider:m.provider,name:m.session_name,heartbeatAt:m.heartbeat_at,
              model:delivery.get(m.id)?.activity?.model??m.model,desktop:delivery.get(m.id),
            }))});
        }
        else if(action==='disconnect'){
          const result=c.disconnect(owner);
          state.db.prepare('DELETE FROM binding WHERE project=? AND thread=? AND owner=?').run(id,thread,owner);
          output(result);
        }
        else if(['worker-diagnose','worker-release','worker-request-disconnect'].includes(action)){
          const [memberId,connectionId,reason]=args;
          if(args.length!==(action==='worker-diagnose'?1:3))
            throw fault('INVALID_INPUT','Expected member ID and, for a change, the diagnosed connection ID and reason.');
          const result=c.workerConnection(owner,{action:action.slice('worker-'.length),memberId,connectionId,reason});
          if(action==='worker-diagnose' && result.provider==='codex'){
            result.desktop=state.deliveryStatus(id,c).find(item=>item.member===memberId);
            const status=result.desktop?.activity?.status;
            if(status==='busy'||status==='idle') result.busy=status==='busy';
          }
          output(result);
        }
        else if(action==='task'){
          if(args.length!==1) throw fault('INVALID_INPUT','task <project-id> <JSON>');
          const input=JSON.parse(args[0]);
          if(input?.action==='yield') throw fault('INVALID_INPUT','Desktop handoff requires the matching Stop event.');
          const claim=input?.action==='progress' ? c.get(input.message) : null;
          output(c.tasks.command(owner,input,claim?.lease_token));
        }
        else if(action==='broadcast'){
          if(args.length!==3) throw fault('INVALID_INPUT','broadcast <project-id> <key> <subject> <body>');
          const [key,subject,body]=args;
          const record=c.broadcast(owner,{key,subject,body});
          output({id:record.id,recipients:record.deliveries.map(m=>m.recipient_member_id)});
        }
        else if(action==='send'){
          const [toSession,key,subject,body]=args;
          if(args.length!==4)throw fault('INVALID_INPUT','send <project> <member> <key> <subject> <body>');
          output(safe(c.send(owner,{toSession,key,subject,body,kind:'request'})));
        }else if(['claim','reply','ack','renew'].includes(action)){
          const [msg,outcome,body]=args;
          const count=action==='reply'?3:1;
          const attempt=args.length===count ? null : Number(args[count+1]);
          if(!validMessage.test(msg??'') || (attempt!==null && (args.length!==count+2 ||
            args[count]!=='--attempt' || !Number.isSafeInteger(attempt) || attempt<1)))
            throw fault('INVALID_INPUT','Expected exact message ID, arguments and optional --attempt N.');
          if(action==='claim'){
            // Only a deliberate recovery may resume a lease. Delayed or duplicate notifications must stop.
            const x=attempt===null ? c.recover(owner,msg)??c.receive(owner,msg) : c.receive(owner,msg,attempt);
            if(x) trackClaim(state,id,thread,owner,x);
            else if(attempt!==null) state.skippedNotification(id,c,thread,msg,attempt);
            output(x?{...safe(c.markRead(owner,x.id,x.lease_token)),
              revision:c.db.prepare('SELECT revision FROM tasks WHERE message=?').get(x.id)?.revision}:null);
          }else{
            const saved=c.get(msg);
            const x=action!=='renew' && saved?.status==='acked' ? saved : c.recover(owner,msg);
            if(!x || x.lease_owner!==owner || x.recipient_member_id!==bind.member)
              throw fault('NO_CURRENT_CLAIM','No valid lease for this message in this conversation.');
            if(attempt!==null && x.attempts!==attempt)
              throw fault('ATTEMPT_CHANGED','This delivery belongs to a different attempt.');
            if(attempt===null && x.attempts>1)
              throw fault('ATTEMPT_REQUIRED','Use --attempt N from the current claim after redelivery.');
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
