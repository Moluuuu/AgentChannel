import { isAbsolute } from 'node:path';
import { Channel, ChannelError } from '../core/channel.mjs';
import { release } from '../core/maintenance.mjs';

function visible(message) {
  if (!message) return null;
  const {lease_token,lease_owner,...data}=message;
  return data;
}

// Adapter v1. The harness owns the event loop and observes when its turn actually ends.
// Bind every callback to the original claim, never to a mutable "current token".
export function openAdapter({project,provider,sessionId,sessionName,role,model=null}) {
  if (!isAbsolute(project??'') || !['worker','leader'].includes(role))
    throw new ChannelError('INVALID_INPUT','Specify an absolute project and explicit role.');
  const c=new Channel(project);
  let connection;
  try { connection=c.connect({provider,sessionId,sessionName,role,model}); }
  catch(error) { c.close(); throw error; }
  const {owner,memberId}=connection;
  let closed=false;
  return Object.freeze({
    ...release,provider,sessionId,memberId,role,project:c.root,
    capabilities:{automaticWake:false,forceInterrupt:false,cooperativeControl:true},
    heartbeat:()=>c.heartbeat(owner),
    status:()=>({...c.status(),tasks:c.tasks.overview()}),
    send:input=>visible(c.send(owner,input)),
    broadcast:input=>{
      const {deliveries,...post}=c.broadcast(owner,input);
      return {...post,deliveries:deliveries.map(visible)};
    },
    task:input=>c.tasks.command(owner,input),
    receive({idle=false}={}) {
      if (idle!==true) return null;
      const msg=c.receive(owner);
      if (!msg) return null;
      const {id,attempts,lease_token:token}=msg;
      return Object.freeze({
        message:visible(msg),
        read:()=>visible(c.markRead(owner,id,token)),
        renew:()=>visible(c.renew(owner,id,token)),
        reply:result=>visible(c.reply(owner,id,token,result)),
        ack:()=>visible(c.ack(owner,id,token)),
        nack:reason=>visible(c.nack(owner,id,token,reason)),
        progress:fields=>c.tasks.command(owner,{...fields,action:'progress',id:msg.task_id,message:id,attempt:attempts},token),
        control:()=>c.tasks.pending(owner,id,attempts),
        stopped:revision=>c.tasks.yield(owner,{message:id,attempt:attempts,revision},token),
      });
    },
    disconnect() {
      if (closed) return;
      closed=true;
      try { return c.disconnect(owner); } finally { c.close(); }
    },
  });
}
