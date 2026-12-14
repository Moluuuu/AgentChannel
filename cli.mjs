#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { mkdirSync, readFileSync } from 'node:fs';
import { isAbsolute, parse } from 'node:path';

const help = `Agent Channel（Node.js >=24）
node cli.mjs <命令> [选项]
通信命令使用 --project <项目绝对路径> 指定隔离队列，兼容 --project-root。
version    查看当前安装版本
doctor     查看指定项目的兼容性、完整性与任务统计
upgrade    离线备份并升级指定 v5 队列
rollback   --file <v5 备份绝对路径> 仅撤销升级后没有新写入的 v6 队列
web、project-add、project-remove 默认共用本机 Hub，可通过 --hub <绝对路径> 选择其他目录。

connect    --provider <来源> --role leader|worker --session <稳定会话ID> --name <显示名称> [--model <provider/model>]
           --agent 仍可作为 provider 别名；缺省角色仅兼容旧 codex=leader、pi=worker
heartbeat  --owner <connect返回的owner>
task       --owner <owner> --body '<任务 JSON>' | --file <路径> [--lease <当前租约>]
set-model  --owner <owner> --model <当前模型标识>
register   --provider <来源> --role leader|worker --session <稳定会话ID> --name <显示名称>
set-role   --session <members返回的memberId> --role leader|worker
unregister --session <无消息历史的非leader memberId> 注销误登记成员
members    查看项目成员、唯一 leader 与 session 收件队列
disconnect --owner <owner>
worker-diagnose --owner <leader owner> --session <worker memberId>
worker-release --owner <leader owner> --session <worker memberId> --connection <connectionId> --reason <原因>
worker-request-disconnect --owner <leader owner> --session <worker memberId> --connection <connectionId> --reason <原因>
send       --owner <owner> --to-session <memberId> --kind request|notice --key <幂等键>
           [--task <taskId>] [--parent <父消息ID>]；也可用 --to-role leader
           --subject <主题> --body <文本> | --file <UTF-8消息文件>
post       --owner <owner> --key <幂等键> --subject <主题> --body <文本> | --file <文件>
           发布到项目频道；按固定成员逐一排队并记录确认
receive    --owner <owner>                       领取一条消息
recover    --owner <owner> [--id <消息ID>]        恢复此 owner 尚有效的领取结果
wait       --owner <owner> [--timeout-ms 30000]   有限等待并领取一条消息
renew      --owner <owner> --id <消息ID> --lease <租约token>
ack        --owner <owner> --id <消息ID> --lease <租约token>
reply      --owner <owner> --id <消息ID> --lease <租约token>
           --outcome completed|blocked|failed --body <文本> | --file <文件>
nack       --owner <owner> --id <消息ID> --lease <租约token> --reason <原因>
status                                         在线状态和队列计数
inbox      --agent codex|pi [--limit 20]         只查看，不领取
           --session <memberId> 可精确查看某个 session
get        --id <消息ID>                        查看状态及关联信息
read       --owner <owner> --id <消息ID> --lease <租约token> 显式记录已读
events     [--limit 50]                         审计记录（不含正文）
project-add --root <项目目录> [--name <名称>]    注册另一个隔离项目
project-remove --id <项目ID>                    只移除注册，不删除项目数据
manage-codex --session <memberId> --mode enable|disable  授权/停止本地托管
managed-status                                          查看托管、活动 turn 与纠偏状态
managed-release --controller <ID>                       核实原 Supervisor 和宿主已退出后释放遗留控制权
managed-abandon --id <消息ID>                            核实宿主退出后，放弃无法判定的启动（不重跑）
correct    --owner <leader owner> --to-session <worker memberId> --turn <原 turn ID>
           --key <幂等键> --subject <主题> --body <纠偏要求> | --file <文件>
supervise  [--codex-bin <codex.exe 的绝对路径>]             启动该项目的本机 Codex Supervisor，Ctrl+C 停止
web        [--port 4173]                         启动只读本地观察台，Ctrl+C 停止

除 web / supervise 外所有命令单次退出；失败返回非零及 JSON error。owner/lease 为消费者代际标记。
read_at 表示 session 已主动确认读到；ack 表示通知消费完成，request 的业务结果以关联 reply.outcome 为准。
仅 supervise 驱动已授权且位于该项目隔离 Codex home 的会话。未授权的桌面会话仍只会收到入队消息。`;

let channel;
try {
  const { Channel, ChannelError } = await import('./channel.mjs');
  const { positionals, values: v } = parseArgs({ allowPositionals: true, options: Object.fromEntries(
    ['agent','provider','role','session','name','model','owner','to','to-session','to-role','task','parent','kind','key','subject','body','file','id','lease','outcome','reason','limit','timeout-ms','root','port','project-root','project','mode','controller','turn','codex-bin','connection','hub']
      .map(key => [key, { type: 'string' }])) });
  const [command] = positionals;
  if (v.project!==undefined) {
    if (v['project-root']!==undefined) throw new ChannelError('INVALID_INPUT','只指定一个项目路径');
    v['project-root']=v.project;
    delete v.project;
  }
  if (!command || command === 'help') { console.log(help); }
  else {
    const allowed = {
      version:[],doctor:[],upgrade:[],rollback:['file'],
      connect: ['agent','provider','role','session','name','model'], heartbeat: ['owner'], 'set-model': ['owner','model'],
      register: ['provider','role','session','name','model'],
      'set-role': ['session','role'], unregister: ['session'], members: [], disconnect: ['owner'],
      task: ['owner','body','file','lease'],
      'worker-diagnose': ['owner','session'],
      'worker-release': ['owner','session','connection','reason'],
      'worker-request-disconnect': ['owner','session','connection','reason'],
      send: ['owner','to','to-session','to-role','task','parent','kind','key','subject','body','file'], receive: ['owner'],
      post: ['owner','key','subject','body','file'], recover: ['owner','id'], wait: ['owner','timeout-ms'],
      'manage-codex': ['session','mode'], 'managed-status': [], 'managed-release': ['controller'], 'managed-abandon': ['id'],
      correct: ['owner','to-session','turn','key','subject','body','file'], supervise: ['codex-bin'],
      'project-add': ['root','name','hub'], 'project-remove': ['id','hub'], web: ['port','hub'],
      renew: ['owner','id','lease'], ack: ['owner','id','lease'],
      read: ['owner','id','lease'],
      reply: ['owner','id','lease','outcome','body','file'], nack: ['owner','id','lease','reason'],
      status: [], inbox: ['agent','session','limit'], get: ['id'], events: ['limit'],
    };
    if (!allowed[command] || positionals.length !== 1) throw new ChannelError('INVALID_COMMAND', '请运行 help');
    const hubCommand = ['web', 'project-add', 'project-remove'].includes(command);
    for (const key of Object.keys(v)) {
      if (!allowed[command].includes(key) && (key !== 'project-root' || hubCommand))
        throw new ChannelError('INVALID_INPUT', `${command} 不接受 --${key}`);
    }
    const body = () => {
      if (Boolean(v.body) === Boolean(v.file)) throw new ChannelError('INVALID_INPUT', '正文必须在 --body 或 --file 中选择一个');
      return v.file ? readFileSync(v.file, 'utf8') : v.body;
    };
    let result;
    const registry = hubCommand ? await import('./project-registry.mjs') : null;
    const hubRoot = hubCommand ? v.hub ?? registry.defaultHub() : null;
    if(hubCommand && !isAbsolute(hubRoot)) throw new ChannelError('INVALID_HUB','Hub 路径必须是绝对路径');
    if (['version','doctor','upgrade','rollback'].includes(command)) {
      const {release,diagnose,migrate}=await import('./maintenance.mjs');
      result=command==='version'?release:command==='doctor'?diagnose(v['project-root']):migrate(command,v['project-root'],v.file);
      console.log(JSON.stringify({ok:true,result}));
    } else if (command === 'web') {
      const port = v.port === undefined ? 4173 : Number(v.port);
      if (!Number.isInteger(port)) throw new ChannelError('INVALID_INPUT', '--port 必须是整数');
      const { startWebServer } = await import('./web.mjs');
      mkdirSync(hubRoot,{recursive:true});
      const { server, url } = await startWebServer({ hubRoot, port });
      console.log(JSON.stringify({ ok: true, result: { url, readOnly: true, bind: '127.0.0.1' } }));
      await new Promise(resolve => {
        process.once('SIGINT', () => server.close(resolve));
        process.once('SIGTERM', () => server.close(resolve));
      });
    } else if (command === 'project-add' || command === 'project-remove') {
      if(command==='project-add' && !isAbsolute(v.root??'')) throw new ChannelError('INVALID_INPUT','--root 必须是绝对路径');
      result = command === 'project-add'
        ? registry.registerProject(hubRoot, v.root, v.name ?? null)
        : registry.removeProject(hubRoot, v.id);
      console.log(JSON.stringify({ ok: true, result }, null, 2));
    } else {
      if (!v['project-root'])
        throw new ChannelError('INVALID_INPUT', '通信命令必须显式传 --project-root <绝对路径>');
      const projectRoot = v['project-root'];
      if (!isAbsolute(projectRoot) || (process.platform === 'win32' && parse(projectRoot).root.length === 1))
        throw new ChannelError('INVALID_INPUT', '--project-root 必须是绝对路径（Windows 路径须包含盘符或 UNC 共享）');
      channel = new Channel(projectRoot);
    switch (command) {
      case 'task': result = channel.tasks.command(v.owner,JSON.parse(body()),v.lease); break;
      case 'manage-codex':
      case 'managed-status':
      case 'managed-release':
      case 'managed-abandon':
      case 'correct': {
        const { ManagedCodex } = await import('./managed-codex.mjs');
        const managed = new ManagedCodex(channel);
        if (command === 'manage-codex') {
          if (!['enable', 'disable'].includes(v.mode)) throw new ChannelError('INVALID_INPUT', '--mode 需要 enable 或 disable');
          result = managed.configure(v.session, v.mode === 'enable');
        } else if (command === 'managed-status') result = managed.status();
        else if (command === 'managed-abandon') result = managed.abandonUnknown(v.id);
        else if (command === 'managed-release') {
          result = { released: managed.releaseOrphan(v.controller) };
        } else result = managed.correct(v.owner, { to: v['to-session'], turnId: v.turn, key: v.key, subject: v.subject, body: body() });
        break;
      }
      case 'supervise': {
        const { supervise } = await import('./codex-supervisor.mjs');
        const controller = new AbortController();
        const stop = () => controller.abort();
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        try { await supervise(channel, v['codex-bin'] ?? 'codex', controller.signal); }
        finally { process.off('SIGINT', stop); process.off('SIGTERM', stop); }
        result = { stopped: true };
        break;
      }
      case 'connect': result = channel.connect({ agent: v.agent, provider: v.provider, role: v.role,
        sessionId: v.session, sessionName: v.name, model: v.model ?? null }); break;
      case 'heartbeat': result = channel.heartbeat(v.owner); break;
      case 'set-model': result = channel.setModel(v.owner, v.model); break;
      case 'register': result = channel.registerSession({ provider: v.provider, role: v.role,
        sessionId: v.session, sessionName: v.name, model: v.model ?? null }); break;
      case 'set-role': result = channel.setRole(v.session, v.role); break;
      case 'unregister': result = channel.unregisterSession(v.session); break;
      case 'members': result = channel.status(); break;
      case 'disconnect': result = channel.disconnect(v.owner); break;
      case 'worker-diagnose':
      case 'worker-release':
      case 'worker-request-disconnect':
        result = channel.workerConnection(v.owner, {
          action: command.slice('worker-'.length), memberId: v.session, connectionId: v.connection, reason: v.reason,
        });
        break;
      case 'send': result = channel.send(v.owner, { to: v['to-session'] ?? v.to,
        toRole: v['to-role'], taskId: v.task, parentMessageId: v.parent,
        kind: v.kind, key: v.key, subject: v.subject, body: body() }); break;
      case 'post': result = channel.broadcast(v.owner, { key: v.key, subject: v.subject, body: body() }); break;
      case 'receive': result = channel.receive(v.owner); break;
      case 'recover': result = channel.recover(v.owner, v.id ?? null); break;
      case 'wait': {
        const timeoutMs = v['timeout-ms'] === undefined ? 30000 : Number(v['timeout-ms']);
        if (!Number.isInteger(timeoutMs)) throw new ChannelError('INVALID_INPUT', '--timeout-ms 必须是整数');
        result = await channel.wait(v.owner, { timeoutMs });
        break;
      }
      case 'renew': result = channel.renew(v.owner, v.id, v.lease); break;
      case 'ack': result = channel.ack(v.owner, v.id, v.lease); break;
      case 'read': result = channel.markRead(v.owner, v.id, v.lease); break;
      case 'reply': result = channel.reply(v.owner, v.id, v.lease, { body: body(), outcome: v.outcome }); break;
      case 'nack': result = channel.nack(v.owner, v.id, v.lease, v.reason); break;
      case 'status': result = channel.status(); break;
      case 'inbox': result = channel.inbox(v.session ?? v.agent, v.limit ? Number(v.limit) : 20); break;
      case 'get': result = channel.get(v.id); break;
      case 'events': result = channel.events(v.limit ? Number(v.limit) : 50); break;
    }
    console.log(JSON.stringify({ ok: true, result }, null, 2));
    }
  }
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: {
    code: error.code ?? 'CHANNEL_FAILURE', message: error.message,
    ...(error.details ? { details: error.details } : {}),
  } }));
  process.exitCode = 1;
} finally { channel?.close(); }
