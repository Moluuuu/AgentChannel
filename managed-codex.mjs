import { randomUUID } from 'node:crypto';
import { ChannelError } from './channel.mjs';

export const TERMINAL = new Set(['completed', 'failed', 'interrupted']);
const INTERRUPT_RETRY_MS = 5000;

function check(ok, code, reason) { if (!ok) throw new ChannelError(code, reason); }

export class ManagedCodex {
  constructor(channel) { this.channel = channel; this.db = channel.db; }

  configure(memberId, enabled) {
    return this.channel.tx(() => {
      const member = this.db.prepare("SELECT id,archived_at FROM members WHERE id=? AND provider='codex'").get(memberId ?? null);
      check(member, 'CODEX_MEMBER_REQUIRED', '指定一个已登记的 Codex memberId');
      if (enabled) check(member.archived_at === null, 'SESSION_ARCHIVED', '该 Worker 已归档，请先恢复再接入');
      check(!this.active(memberId), 'TURN_ACTIVE', '该会话仍有运行中或未核实的 turn');
      this.channel.settle();
      check(!this.db.prepare("SELECT 1 FROM messages WHERE recipient_member_id=? AND status='inflight'").get(memberId),
        'DELIVERY_ACTIVE', '先结束手动领取中的消息');
      if (!enabled) check(!this.db.prepare(`SELECT 1 FROM codex_interrupts i JOIN messages m ON m.id=i.correction_id
        WHERE m.recipient_member_id=? AND m.status='pending'`).get(memberId),
        'CORRECTION_PENDING', '等待已登记的优先纠偏完成或过期');
      if (enabled) this.db.prepare('INSERT OR IGNORE INTO codex_managed(member_id) VALUES(?)').run(memberId);
      else this.db.prepare('DELETE FROM codex_managed WHERE member_id=?').run(memberId);
      return { memberId, managed: enabled };
    });
  }

  acquire() {
    return this.channel.tx(() => {
      const current = this.controller();
      check(!current, 'CONTROLLER_BUSY', `Supervisor 尚未释放（PID ${current?.pid}）；先核实旧进程与 App Server 已退出`);
      const id = randomUUID();
      this.db.prepare('INSERT INTO codex_controller VALUES(1,?,?,?)').run(id, process.pid, this.channel.clock());
      return id;
    });
  }

  controller() { return this.db.prepare('SELECT id,pid,heartbeat_at FROM codex_controller WHERE slot=1').get(); }

  release(id) { return this.db.prepare('DELETE FROM codex_controller WHERE id=?').run(id).changes === 1; }

  releaseOrphan(id) {
    const current = this.controller();
    check(current && current.id === id, 'CONTROLLER_MISMATCH', '未找到指定的控制权');
    let exited = false;
    try { process.kill(current.pid, 0); } catch (error) { exited = error.code === 'ESRCH'; }
    check(exited, 'CONTROLLER_BUSY', '旧 Supervisor 进程仍存在或无法确认已退出');
    return this.release(id);
  }

  abandonUnknown(messageId) {
    const c = this.channel;
    return c.tx(() => {
      check(!this.controller(), 'CONTROLLER_BUSY', '核实 Supervisor 和 App Server 都已退出后再处理');
      const run = this.db.prepare(`SELECT member_id FROM codex_runs WHERE message_id=?
        AND turn_id IS NULL AND finished_at IS NULL`).get(messageId ?? null);
      check(run, 'NO_UNBOUND_RUN', '仅可放弃未绑定宿主 turn 的启动记录');
      const row = c.get(messageId);
      const member = this.db.prepare('SELECT * FROM members WHERE id=?').get(run.member_id);
      const reason = '管理员放弃无法核实结果的启动记录；没有重跑，已发生的操作可能仍在。';
      this.db.prepare("UPDATE codex_runs SET finished_at=?,host_status='unverified' WHERE message_id=?").run(c.clock(), messageId);
      this.db.prepare('UPDATE codex_managed SET last_error=NULL WHERE member_id=?').run(member.id);
      this.result(member, row, 'unverified', { outcome: 'blocked', body: reason });
      c.event('unverified_start_abandoned', row.id, 'codex', {}, member.id);
      return c.get(messageId);
    });
  }

  fence(id) {
    check(this.db.prepare('UPDATE codex_controller SET heartbeat_at=? WHERE id=?').run(this.channel.clock(), id).changes === 1,
      'CONTROLLER_FENCED', 'Supervisor 控制权已释放');
  }

  members() {
    return this.db.prepare(`SELECT m.*, c.last_error AS host_error FROM codex_managed c
      JOIN members m ON m.id=c.member_id ORDER BY m.created_at,m.id`).all();
  }

  active(memberId) {
    return this.db.prepare('SELECT * FROM codex_runs WHERE member_id=? AND finished_at IS NULL').get(memberId);
  }

  status() {
    return {
      members: this.db.prepare('SELECT * FROM codex_managed ORDER BY member_id').all(),
      active: this.db.prepare('SELECT * FROM codex_runs WHERE finished_at IS NULL ORDER BY member_id').all(),
      interrupts: this.db.prepare(`SELECT i.*,r.member_id,r.turn_id,r.host_status FROM codex_interrupts i
        JOIN codex_runs r ON r.message_id=i.target_id ORDER BY i.requested_at DESC,i.rowid DESC LIMIT 100`).all(),
      controller: this.controller() ?? null,
    };
  }

  correct(owner, { to, turnId, key, subject, body }) {
    const c = this.channel;
    return c.tx(() => {
      const leader = c.owner(owner);
      check(leader.role === 'leader', 'LEADER_REQUIRED', '只有项目 leader 可以中断 worker 的 turn');
      const target = c.resolveRecipient({ toSession: to });
      check(target.role === 'worker' && this.db.prepare('SELECT 1 FROM codex_managed WHERE member_id=?').get(target.id),
        'MANAGED_WORKER_REQUIRED', '仅支持中断本项目受托管的 Codex worker');
      const run = this.db.prepare('SELECT * FROM codex_runs WHERE member_id=? AND turn_id=?').get(target.id, turnId ?? null);
      check(run, 'STALE_TURN', '未找到匹配的宿主 turn，先读取 managed-status');
      const existing = this.db.prepare(`SELECT i.correction_id,m.sender_member_id,m.idempotency_key FROM codex_interrupts i
        JOIN messages m ON m.id=i.correction_id WHERE i.target_id=?`).get(run.message_id);
      if (existing) check(existing.sender_member_id === leader.id && existing.idempotency_key === key,
        'CORRECTION_EXISTS', '原 turn 已有关联纠偏请求');
      else check(run.finished_at === null, 'STALE_TURN', '原 turn 已结束；请用普通 send 派发新任务');
      const correction = c.insert(c.validateEnvelope(leader, { toSession: target.id, kind: 'request',
        key, subject, body, parentMessageId: run.message_id }));
      if (existing) return correction;
      check(!correction.duplicate, 'IDEMPOTENCY_CONFLICT', '此幂等键已用于普通消息');
      this.db.prepare('INSERT INTO codex_interrupts(correction_id,target_id,requested_at) VALUES(?,?,?)')
        .run(correction.id, run.message_id, c.clock());
      c.event('interrupt_requested', correction.id, leader.provider, { turnId, targetId: run.message_id }, leader.id);
      return correction;
    });
  }

  ready(memberId) {
    return this.db.prepare(`SELECT m.id FROM messages m LEFT JOIN codex_interrupts i ON i.correction_id=m.id
      WHERE m.recipient_member_id=? AND m.status='pending' AND m.available_at<=?
        AND (i.correction_id IS NULL OR i.stopped_at IS NOT NULL)
      ORDER BY (i.correction_id IS NOT NULL) DESC,m.created_at,m.rowid LIMIT 1`).get(memberId, this.channel.clock());
  }

  isCorrection(messageId) {
    return Boolean(this.db.prepare('SELECT 1 FROM codex_interrupts WHERE correction_id=?').get(messageId));
  }

  reserve(id, memberId) {
    const c = this.channel;
    return c.tx(() => {
      this.fence(id);
      if (this.active(memberId) || !this.db.prepare('SELECT 1 FROM codex_managed WHERE member_id=?').get(memberId)) return null;
      c.settle();
      const row = this.ready(memberId);
      if (!row) return null;
      this.db.prepare("UPDATE messages SET status='inflight',attempts=attempts+1 WHERE id=?").run(row.id);
      this.db.prepare('INSERT INTO codex_runs(message_id,member_id) VALUES(?,?)').run(row.id, memberId);
      this.db.prepare('UPDATE codex_managed SET last_error=NULL WHERE member_id=?').run(memberId);
      return c.get(row.id);
    });
  }

  started(id, messageId, turnId, model = null) {
    check(typeof turnId === 'string' && turnId.length > 0, 'INVALID_HOST_TURN', '宿主没有返回有效 turn ID');
    const c = this.channel;
    c.tx(() => {
      this.fence(id);
      const now = c.clock();
      const run = this.db.prepare(`UPDATE codex_runs SET turn_id=?,started_at=? WHERE message_id=? AND turn_id IS NULL
        AND finished_at IS NULL RETURNING member_id`).get(turnId, now, messageId);
      check(run, 'TURN_CONFLICT', '不能重复绑定宿主 turn');
      if (typeof model === 'string' && model.length > 0 && model.length <= 160) {
        this.db.prepare('UPDATE members SET model=? WHERE id=?').run(model, run.member_id);
        this.db.prepare('UPDATE messages SET recipient_model=? WHERE id=?').run(model, messageId);
      }
      this.db.prepare('UPDATE codex_interrupts SET correction_started_at=? WHERE correction_id=?').run(now, messageId);
      c.event('host_turn_started', messageId, 'codex', { turnId }, run.member_id);
    });
  }

  interruptCommand(id, run) {
    return this.channel.tx(() => {
      this.fence(id);
      const now = this.channel.clock();
      return this.db.prepare(`UPDATE codex_interrupts SET dispatch_at=? WHERE target_id=? AND accepted_at IS NULL
        AND stopped_at IS NULL AND (dispatch_at IS NULL OR dispatch_at<=?)
        AND EXISTS(SELECT 1 FROM messages WHERE id=correction_id AND expires_at>?)
        RETURNING correction_id`).get(now, run.message_id, now - INTERRUPT_RETRY_MS, now);
    });
  }

  interruptReceipt(id, correctionId, error = null) {
    this.channel.tx(() => {
      this.fence(id);
      this.db.prepare('UPDATE codex_interrupts SET accepted_at=?,last_error=? WHERE correction_id=?')
        .run(error ? null : this.channel.clock(), error, correctionId);
    });
  }

  error(id, memberId, reason) {
    this.channel.tx(() => {
      this.fence(id);
      this.db.prepare('UPDATE codex_managed SET last_error=? WHERE member_id=?').run(reason, memberId);
    });
  }

  connectionError(id, error) {
    this.channel.tx(() => {
      this.fence(id);
      const value = error ? `HOST_CONNECTION：${error.code ?? 'HOST_IO'}：${error.message}` : null;
      this.db.prepare(`UPDATE codex_managed SET last_error=?
        WHERE last_error IS NULL OR last_error LIKE 'HOST_CONNECTION：%'`).run(value);
      this.channel.event(error ? 'codex_host_disconnected' : 'codex_host_ready', null, 'codex',
        error ? { code: error.code ?? 'HOST_IO' } : {});
    });
  }

  finish(id, member, turn, result) {
    check(TERMINAL.has(turn.status), 'TURN_NOT_TERMINAL', '宿主 turn 仍未停止');
    const c = this.channel;
    return c.tx(() => {
      this.fence(id);
      const run = this.active(member.id);
      check(run?.turn_id && run.turn_id === turn.id, 'STALE_TURN', '终态不属于当前运行的 turn');
      const now = c.clock();
      this.db.prepare('UPDATE codex_runs SET finished_at=?,host_status=? WHERE message_id=?').run(now, turn.status, run.message_id);
      this.db.prepare('UPDATE codex_interrupts SET stopped_at=? WHERE target_id=?').run(now, run.message_id);
      this.db.prepare('UPDATE codex_managed SET last_error=NULL WHERE member_id=?').run(member.id);
      const row = c.get(run.message_id);
      if (turn.status === 'completed') {
        this.db.prepare('UPDATE messages SET read_at=? WHERE id=?').run(now, row.id);
        c.event('read', row.id, 'codex', { memberId: member.id }, member.id);
      }
      this.result(member, row, turn.status, result);
      c.event('host_turn_stopped', row.id, 'codex', { turnId: turn.id, status: turn.status }, member.id);
      return c.get(row.id);
    });
  }

  result(member, row, status, report) {
    const c = this.channel;
    if (row.kind === 'request') {
      c.markAcked(row);
      c.insert(c.validateEnvelope(member, { toSession: row.sender_member_id, kind: 'reply', subject: row.subject,
        body: report.body, key: `reply:${row.id}`, replyTo: row.id, outcome: report.outcome,
        taskId: row.task_id, parentMessageId: row.id }));
    } else if (status === 'completed') c.markAcked(row);
    else this.db.prepare("UPDATE messages SET status='dead',last_error=? WHERE id=?").run(`host:${status}`, row.id);
  }
}
