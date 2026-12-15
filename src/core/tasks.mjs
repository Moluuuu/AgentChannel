import { createHash } from 'node:crypto';
import { ChannelError, ownerFingerprint } from './channel.mjs';

export function migrateTasks(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, parent TEXT REFERENCES tasks(id), message TEXT NOT NULL UNIQUE REFERENCES messages(id),
      worker TEXT NOT NULL REFERENCES members(id), title TEXT NOT NULL, instructions TEXT NOT NULL,
      priority INTEGER NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
      progress INTEGER NOT NULL DEFAULT 0, direction TEXT, blocker TEXT, result TEXT REFERENCES messages(id),
      control TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL, deadline INTEGER
    );
    CREATE TABLE IF NOT EXISTS task_dependencies (
      task TEXT REFERENCES tasks(id), dependency TEXT REFERENCES tasks(id), PRIMARY KEY(task,dependency)
    );
    CREATE INDEX IF NOT EXISTS task_dependents ON task_dependencies(dependency);
    CREATE INDEX IF NOT EXISTS task_children ON tasks(parent);
    CREATE TABLE IF NOT EXISTS task_history (
      seq INTEGER PRIMARY KEY, task TEXT NOT NULL REFERENCES tasks(id), revision INTEGER NOT NULL,
      at INTEGER NOT NULL, actor TEXT, action TEXT NOT NULL, message TEXT, detail TEXT NOT NULL,
      UNIQUE(task,revision)
    );
    PRAGMA user_version=6;
  `);
}

// Use the same ordering for automatic notifications and transactional claims.
export function inboxOrder(c) {
  return c.schemaVersion>=6
    ? 'coalesce((SELECT priority FROM tasks WHERE message=messages.id),0) DESC, created_at,rowid'
    : 'created_at,rowid';
}

function check(ok,code,text) {
  if (!ok) throw new ChannelError(code,text);
}
function sentence(value,name,max=2000) {
  check(typeof value==='string' && value.trim() && value.length<=max,'INVALID_INPUT',name+' 必须为非空文本，最多 '+max+' 字符');
  return value;
}
const fingerprint = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const terminal=new Set(['accepted','cancelled']);
const interventions=new Set(['correct','pause','cancel','reassign']);
const actions=new Set([...interventions,'accept','reject','resume','retry','progress']);
const selectTask=`SELECT t.*,m.attempts AS attempt,m.status AS delivery,m.lease_until AS leaseUntil,
  m.sender_member_id AS leader,r.body AS evidence,r.outcome
  FROM tasks t JOIN messages m ON t.message=m.id LEFT JOIN messages r ON r.id=t.result`;

export class TaskBoard {
  constructor(channel) {
    this.c=channel;
    this.db=channel.db;
  }
  row(id) {
    const row=this.db.prepare('SELECT * FROM tasks WHERE id=?').get(sentence(id,'task id',200));
    check(row,'TASK_NOT_FOUND','当前项目没有该任务');
    return row;
  }
  view(row) {
    const {control,...task}=row;
    const intent=control && JSON.parse(control);
    const dependencies=this.db.prepare('SELECT dependency FROM task_dependencies WHERE task=? ORDER BY dependency')
      .all(task.id).map(x=>x.dependency);
    return {...task,dependencies,overdue:!!task.deadline && task.deadline<=this.c.clock() && !terminal.has(task.state),
      control:intent ? {action:intent.action,reason:intent.reason,worker:intent.worker,requested:intent.requested} : null};
  }
  list() {
    if (this.c.schemaVersion<6) return [];
    return this.db.prepare(selectTask+' ORDER BY t.updated DESC,t.rowid DESC').all().map(row=>this.view(row));
  }
  overview() {
    if (this.c.schemaVersion<6) return [];
    return this.db.prepare(`SELECT id,worker,title,state,revision,message,progress,direction,blocker,deadline,
      (SELECT attempts FROM messages WHERE id=tasks.message) AS attempt FROM tasks
      WHERE state NOT IN ('accepted','cancelled') ORDER BY updated DESC`).all();
  }
  expire(now,eligible) {
    if (this.c.schemaVersion<6) return;
    const delayed=this.db.prepare(`SELECT * FROM tasks WHERE state IN ('queued','waiting')
      AND deadline<=?`).all(now);
    for (const task of delayed) {
      if (eligible && !eligible(this.c.get(task.message))) continue;
      this.db.prepare("UPDATE messages SET status='dead',last_error='TASK_TIMEOUT' WHERE id=?").run(task.message);
      this.save(task,null,'timeout',{state:'failed',blocker:'TASK_TIMEOUT'});
    }
  }
  show(id) {
    const row=this.db.prepare(selectTask+' WHERE t.id=?').get(sentence(id,'id',200));
    check(row,'TASK_NOT_FOUND','当前项目没有该任务');
    return {...this.view(row),history:this.db.prepare('SELECT * FROM task_history WHERE task=? ORDER BY seq')
      .all(id).map(x=>({...x,detail:JSON.parse(x.detail)}))};
  }
  record(task,actor,action,detail={}) {
    this.db.prepare('INSERT INTO task_history(task,revision,at,actor,action,message,detail) VALUES(?,?,?,?,?,?,?)')
      .run(task.id,task.revision,task.updated,actor,action,task.message,JSON.stringify(detail));
    this.c.event('task_'+action,task.message,null,{taskId:task.id,revision:task.revision,state:task.state},actor);
  }
  save(task,actor,action,changes,detail) {
    const next={...task,...changes,revision:task.revision+1,updated:this.c.clock()};
    this.db.prepare(`UPDATE tasks SET message=?,worker=?,priority=?,state=?,revision=?,progress=?,direction=?,
      blocker=?,result=?,control=?,updated=?,deadline=? WHERE id=?`)
      .run(next.message,next.worker,next.priority,next.state,next.revision,next.progress,next.direction,
        next.blocker,next.result,next.control,next.updated,next.deadline,next.id);
    this.record(next,actor,action,detail);
    return next;
  }
  worker(id) {
    const row=this.db.prepare("SELECT * FROM members WHERE id=? AND role='worker' AND archived_at IS NULL")
      .get(sentence(id,'worker',200));
    check(row,'WORKER_REQUIRED','请选择本项目未归档的 Worker');
    check(!this.db.prepare('SELECT 1 FROM codex_managed WHERE member_id=?').get(id),
      'MANAGED_RECEIVER','独立托管线程不支持任务调度');
    return row;
  }
  ready(id) {
    return !this.db.prepare(`SELECT 1 FROM task_dependencies d JOIN tasks t ON d.dependency=t.id
      WHERE d.task=? AND t.state<>'accepted' LIMIT 1`).get(id);
  }
  create(actor,input,existing=null) {
    check(actor.role==='leader','LEADER_REQUIRED','只有 Leader 可以派发任务');
    const {parent=null,dependencies=[],priority=0,deadline=null}=input;
    check(priority===0 || priority===1,'INVALID_INPUT','priority 为 0 或 1');
    check(deadline===null || Number.isSafeInteger(deadline) && deadline>0,'INVALID_INPUT','deadline 应为 Unix 毫秒');
    check(Array.isArray(dependencies) && dependencies.length<=100,'INVALID_INPUT','dependencies 应为最多 100 个任务 ID 的数组');
    const deps=[...new Set(dependencies.map(id=>sentence(id,'dependency',200)))].sort();
    const signature=fingerprint([parent,deps,priority,deadline]);
    let msg=existing;
    if (!msg) {
      const target=this.worker(input.worker);
      const env=this.c.validateEnvelope(actor,{toSession:target.id,key:input.key,kind:'request',subject:input.title,body:input.body});
      check(!/^(reply|dispatch):/.test(env.key),'RESERVED_KEY','该幂等键前缀保留给内部使用');
      msg=this.c.insert(env);
    }
    if (msg.duplicate) {
      const first=this.db.prepare('SELECT detail FROM task_history WHERE message=? AND revision=1').get(msg.id);
      check(first && JSON.parse(first.detail).signature===signature,'IDEMPOTENCY_CONFLICT','任务参数与首次派发不一致');
      return msg.task_id;
    }
    const ancestors=new Set();
    let cursor=parent;
    while (cursor!==null) {
      const p=this.row(cursor);
      check(!terminal.has(p.state),'TASK_CLOSED','父任务已结束');
      ancestors.add(p.id);
      cursor=p.parent;
    }
    for (const id of deps) {
      check(this.row(id).state!=='cancelled','TASK_CANCELLED','不能依赖已取消的任务');
      if (!ancestors.size) continue;
      const required=this.db.prepare(`WITH RECURSIVE edges(src,dst) AS (
        SELECT task,dependency FROM task_dependencies UNION ALL SELECT parent,id FROM tasks WHERE parent IS NOT NULL
      ), needed(id) AS (SELECT ? UNION SELECT dst FROM edges JOIN needed ON src=needed.id)
      SELECT id FROM needed`).all(id);
      check(!required.some(row=>ancestors.has(row.id)),'TASK_CYCLE','依赖会形成循环验收');
    }
    const now=this.c.clock();
    const id=msg.task_id;
    this.db.prepare(`INSERT INTO tasks(id,parent,message,worker,title,instructions,priority,state,created,updated,deadline)
      VALUES(?,?,?,?,?,?,?,'queued',?,?,?)`).run(id,parent,msg.id,msg.recipient_member_id,msg.subject,msg.body,priority,now,now,deadline);
    for (const dep of deps) this.db.prepare('INSERT INTO task_dependencies VALUES(?,?)').run(id,dep);
    if (!this.ready(id)) {
      this.db.prepare("UPDATE tasks SET state='waiting' WHERE id=?").run(id);
      this.db.prepare("UPDATE messages SET status='held' WHERE id=?").run(msg.id);
    }
    this.record(this.row(id),actor.id,'created',{signature,parent,dependencies:deps,priority,deadline});
    return id;
  }
  // Called inside Channel transactions, including delivery expiry and NACK.
  delivery(msg,event,detail={}) {
    if (this.c.schemaVersion<6) return;
    const task=this.db.prepare('SELECT * FROM tasks WHERE message=?').get(msg.id);
    if (!task) return;
    const actor=msg.recipient_member_id;
    if (event==='claimed') return this.save(task,actor,event,{state:'running'},detail);
    if (event==='reply') {
      check(!task.control,'CONTROL_PENDING','任务有待处理的 Leader 指令，请先停止本轮并确认');
      const state=detail.outcome==='completed'?'review':detail.outcome;
      return this.save(task,actor,event,{state,result:detail.id,progress:state==='review'?100:task.progress,
        blocker:state==='review'?null:detail.body.slice(0,2000)},{id:detail.id,outcome:detail.outcome});
    }
    if (task.control) {
      // Losing a lease is not proof that a remote operation has stopped.
      this.db.prepare("UPDATE messages SET status='held' WHERE id=?").run(msg.id);
      return this.save(task,null,'unconfirmed',{state:'uncertain',control:null,blocker:'控制请求未确认，请核实旧轮次再恢复'},
        {action:JSON.parse(task.control).action,...detail});
    }
    return this.save(task,null,event,{state:event==='dead'?'failed':'queued',blocker:detail.reason},detail);
  }
  releaseDependents(id,actor) {
    const waiting=this.db.prepare(`SELECT t.* FROM tasks t JOIN task_dependencies d ON d.task=t.id
      WHERE d.dependency=? AND t.state='waiting'`).all(id);
    const now=this.c.clock();
    for (const task of waiting) {
      if (!this.ready(task.id)) continue;
      this.db.prepare("UPDATE messages SET status='pending',available_at=?,expires_at=? WHERE id=? AND status='held'")
        .run(now,now+this.c.policy.messageTtlMs,task.message);
      this.save(task,actor,'ready',{state:'queued'});
    }
  }
  finishControl(task,actor,command) {
    const {action,reason,worker}=command;
    const previous=this.c.get(task.message);
    this.db.prepare(`UPDATE messages SET status='superseded',last_error=?,lease_until=NULL,lease_token=NULL,
      lease_owner=NULL,handling_deadline=NULL WHERE id=? AND status IN ('pending','inflight','held')`)
      .run(action,previous.id);
    const detail={reason,previous:previous.id,attempt:previous.attempts};
    if (action==='cancel' || action==='pause') {
      return this.save(task,actor.id,action,{state:action==='pause'?'paused':'cancelled',control:null},detail);
    }
    const target=this.worker(worker??task.worker);
    const priority=action==='correct'?2:task.priority;
    const previousOrders=this.db.prepare(`SELECT action,json_extract(detail,'$.reason') AS reason FROM task_history
      WHERE task=? AND action IN ('correct','reject','pause','reassign','resume','retry') ORDER BY seq`).all(task.id);
    let context=[task.instructions,...previousOrders.map(x=>'此前指令（'+x.action+'）：'+x.reason),
      task.direction && '最近进展：'+task.direction,task.blocker && '阻塞：'+task.blocker,
      'Leader 指令（'+action+'）：'+reason].filter(Boolean).join('\n\n');
    if (Buffer.byteLength(context)>this.c.policy.maxBodyBytes)
      context='请先用 task show 查阅任务 '+task.id+' 的原文与历史，再执行最新指令：'+reason;
    const next=this.c.insert(this.c.validateEnvelope(actor,{kind:'request',toSession:target.id,
      key:'dispatch:'+task.id+':'+task.revision,subject:task.title,body:context,taskId:task.id,parentMessageId:task.message}));
    const ready=this.ready(task.id);
    if (!ready) this.db.prepare("UPDATE messages SET status='held' WHERE id=?").run(next.id);
    return this.save(task,actor.id,action,{message:next.id,worker:target.id,control:null,priority,
      deadline:command.deadline,
      state:ready?'queued':'waiting',result:null,blocker:null,progress:0},detail);
  }
  pending(owner,message,attempt) {
    if (this.c.schemaVersion<6) return null;
    const row=this.db.prepare('SELECT * FROM tasks WHERE message=? AND control IS NOT NULL').get(message);
    if (!row) return null;
    const msg=this.c.get(message);
    const ctl=JSON.parse(row.control);
    if (this.c.leader()?.id!==ctl.leader || !this.db.prepare(
      "SELECT 1 FROM members WHERE id=? AND owner=? AND released=0 AND role='worker'").get(row.worker,owner) ||
        ctl.attempt!==attempt || msg.attempts!==attempt || msg.status!=='inflight' ||
        owner!==msg.lease_owner || ctl.lease!==ownerFingerprint(msg.lease_token) || msg.lease_until<=this.c.clock()) return null;
    return {id:row.id,message,attempt,revision:row.revision,action:ctl.action,reason:ctl.reason};
  }
  yield(owner,{message,attempt,revision},token) {
    return this.c.tx(()=>{
      const actor=this.c.owner(owner);
      const intent=this.pending(owner,message,attempt);
      check(intent && intent.revision===revision,'CONTROL_CHANGED','已无匹配本轮的控制请求');
      this.c.claim(actor,owner,message,token);
      const task=this.row(intent.id);
      const ctl=JSON.parse(task.control);
      const leader=this.c.leader();
      check(leader?.id===ctl.leader && actor.role==='worker','ROLE_CHANGED','角色已变化，请重新核实任务');
      this.finishControl(task,leader,ctl);
      return this.show(task.id);
    });
  }
  command(owner,input,token=null) {
    check(input && typeof input==='object' && !Array.isArray(input),'INVALID_INPUT','必须提供任务操作对象');
    const {action,id,revision}=input;
    if (action==='yield') return this.yield(owner,input,token);
    return this.c.tx(()=>{
      const actor=this.c.owner(owner);
      if (action==='list') return this.list();
      if (action==='show') return this.show(id);
      if (action==='create') return this.show(this.create(actor,input));
      check(actions.has(action),'INVALID_INPUT','未知任务操作');
      const task=this.row(id);
      check(Number.isSafeInteger(revision) && revision===task.revision,'TASK_CHANGED','任务已变化，请刷新后重试');
      const msg=this.c.get(task.message);
      if (action==='progress') {
        check(task.worker===actor.id && task.state==='running' && input.message===task.message && input.attempt===msg.attempts,
          'ATTEMPT_CHANGED','仅当前执行者可汇报进度');
        this.c.claim(actor,owner,msg.id,token);
        const {progress,direction,blocker=null}=input;
        check(Number.isInteger(progress) && progress>=0 && progress<=100,'INVALID_INPUT','progress 必须是 0..100 的整数');
        sentence(direction,'direction');
        if (blocker!==null) sentence(blocker,'blocker');
        const changes={progress,direction,blocker};
        if (progress===task.progress && direction===task.direction && blocker===task.blocker) return this.show(id);
        const next=this.save(task,actor.id,action,changes,changes);
        this.c.insert(this.c.validateEnvelope(actor,{kind:'notice',toRole:'leader',taskId:id,
          key:'dispatch:progress:'+id+':'+next.revision,subject:'任务进度 '+progress+'%',parentMessageId:msg.id,
          body:direction+(blocker?'\n阻塞：'+blocker:'')}));
        return this.show(id);
      }
      check(actor.role==='leader','LEADER_REQUIRED','仅当前 Leader 可管理任务');
      check(!terminal.has(task.state) && !task.control,'TASK_STATE','任务已关闭或正在等待控制确认');
      const reason=sentence(input.reason,'reason');
      if (action==='accept') {
        check(task.state==='review','TASK_STATE','只能验收已提交的任务');
        check(!this.db.prepare("SELECT 1 FROM tasks WHERE parent=? AND state NOT IN ('accepted','cancelled')").get(id),
          'CHILD_OPEN','请先验收或取消所有子任务');
        this.save(task,actor.id,action,{state:'accepted'},{reason});
        this.releaseDependents(id,actor.id);
        return this.show(id);
      }
      if (action==='reject') check(task.state==='review','TASK_STATE','只能驳回待验收任务');
      if (action==='retry') check(['failed','blocked'].includes(task.state),'TASK_STATE','只能重试失败或阻塞任务');
      if (action==='resume') check(['paused','uncertain'].includes(task.state),'TASK_STATE','只能恢复已暂停或待核实任务');
      if (action==='pause' || action==='correct')
        check(['running','queued','waiting'].includes(task.state),'TASK_STATE','当前状态无法执行该操作');
      if (action==='cancel') {
        check(!this.db.prepare(`SELECT 1 FROM tasks WHERE state NOT IN ('accepted','cancelled') AND
          (parent=? OR id IN (SELECT task FROM task_dependencies WHERE dependency=?))`).get(id,id),
          'TASK_REFERENCED','请先处理引用该任务的子任务或依赖项');
      }
      const worker=action==='reassign'?this.worker(input.worker).id:task.worker;
      if (action==='reassign') check(worker!==task.worker,'INVALID_INPUT','改派需选择另一名 Worker');
      const deadline=input.deadline ?? (task.deadline>this.c.clock()?task.deadline:null);
      check(deadline===null || Number.isSafeInteger(deadline) && deadline>this.c.clock(),'INVALID_INPUT','请指定未来的截止时间');
      const ctl={action,reason,worker,leader:actor.id,requested:this.c.clock(),deadline};
      if (msg.status==='inflight') {
        check(interventions.has(action) && input.message===msg.id && input.attempt===msg.attempts &&
          msg.lease_until>this.c.clock(),'ATTEMPT_CHANGED','请指定当前运行的 message 和 attempt');
        this.worker(task.worker);
        ctl.attempt=msg.attempts;
        ctl.lease=ownerFingerprint(msg.lease_token);
        this.save(task,actor.id,'control_requested',{state:'stopping',control:JSON.stringify(ctl)},
          {action,reason,worker,attempt:ctl.attempt});
      } else this.finishControl(task,actor,ctl);
      return this.show(id);
    });
  }
}
