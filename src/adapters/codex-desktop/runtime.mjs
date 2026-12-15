import { ownerFingerprint as hash } from '../../core/channel.mjs';

const terminal = new Set(['Stop','Interrupt','SessionEnd']);
const evidenceMs = 90000;

export function setupRuntime(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS desktop_run (
    project TEXT, thread TEXT, generation TEXT, turn TEXT, message TEXT, attempt INTEGER,
    lease TEXT, started INTEGER, last_seen INTEGER, phase TEXT, reminded INTEGER, renewed INTEGER,
    PRIMARY KEY(project,thread));
    CREATE TABLE IF NOT EXISTS desktop_events (
      seq INTEGER PRIMARY KEY, project TEXT, thread TEXT, message TEXT, attempt INTEGER,
      event TEXT, observed INTEGER);`);
}

function audit(state, run, event, now) {
  state.db.prepare(`INSERT INTO desktop_events(project,thread,message,attempt,event,observed)
    VALUES(?,?,?,?,?,?)`).run(run.project,run.thread,run.message,run.attempt,event,now);
}

export function trackClaim(state, project, thread, owner, message) {
  const now = Date.now();
  const generation = hash(owner);
  // A model callback can replace PreToolUse before the shell reaches claim.
  // The claim itself proves execution. Only associate it with a recent, non-terminal turn.
  const activity = state.db.prepare(`SELECT turn FROM desktop_activity WHERE project=? AND thread=?
    AND generation=? AND event IN ('PreToolUse','PostToolUse','PreModelRequest','PostModelRequest')
    AND turn IS NOT NULL AND observed BETWEEN ? AND ?
    AND (SELECT count(*) FROM binding WHERE thread=?)=1`)
    .get(project,thread,generation,now-30000,now,thread);
  if (!activity || state.mode(project) !== 'active') return;
  const tracked=state.db.prepare(`INSERT INTO desktop_run VALUES(?,?,?,?,?,?,?,?,?,'running',NULL,NULL)
    ON CONFLICT(project,thread) DO UPDATE SET generation=excluded.generation,turn=excluded.turn,
    message=excluded.message,attempt=excluded.attempt,lease=excluded.lease,started=excluded.started,
    last_seen=excluded.last_seen,phase='running',reminded=NULL,renewed=NULL
    WHERE desktop_run.message<>excluded.message OR desktop_run.attempt<>excluded.attempt`)
    .run(project,thread,generation,activity.turn,message.id,message.attempts,hash(message.lease_token),now,now);
  if (tracked.changes) audit(state,{project,thread,message:message.id,attempt:message.attempts},'tracking',now);
}

function activeMessage(c, binding, run) {
  if (!binding || hash(binding.owner)!==run.generation) return null;
  const msg = c.get(run.message);
  return msg?.status==='inflight' && msg.recipient_member_id===binding.member &&
    msg.attempts===run.attempt && msg.lease_owner===binding.owner && hash(msg.lease_token)===run.lease &&
    msg.lease_until>c.clock() ? msg : null;
}

function finalPhase(msg,run) {
  return msg?.status==='acked' && msg.attempts===run.attempt && hash(msg.lease_token)===run.lease
    ? 'completed' : 'expired';
}

export function observeRun(state, c, binding, thread, input, handoff) {
  const { project,owner } = binding;
  const { hook_event_name:event,turn_id:turn,model } = input;
  const generation = hash(owner);
  const now = Date.now();
  const turnHash = typeof turn==='string' && turn ? hash(turn) : null;
  const slug = typeof model==='string' && /^[\w./:-]{1,160}$/.test(model) ? model : null;
  const run = state.db.prepare('SELECT * FROM desktop_run WHERE project=? AND thread=?').get(project,thread);
  const matches = run && run.generation===generation && run.turn===turnHash;
  if (run && run.phase==='running' && !matches && terminal.has(event) && event!=='SessionEnd') return;
  const changed = state.db.prepare(`INSERT INTO desktop_activity
    SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM binding JOIN project_mode USING(project)
      WHERE project=? AND thread=? AND owner=? AND mode='active')
    ON CONFLICT(project,thread) DO UPDATE SET generation=excluded.generation,turn=excluded.turn,
      event=excluded.event,observed=excluded.observed,model=coalesce(excluded.model,
        CASE WHEN generation=excluded.generation THEN model END)`)
    .run(project,thread,generation,event,turnHash,slug,now,project,thread,owner).changes;
  if (!changed || !run || run.generation!==generation || run.phase==='yielded') return;
  if (!matches && !['SessionEnd','UserPromptSubmit','SessionStart'].includes(event)) return;
  const msg = activeMessage(c,binding,run);
  const control=matches && run.phase==='running' && msg && c.tasks.pending(owner,msg.id,run.attempt);
  if (control) {
    const reason='Agent Channel: the Leader requested '+control.action+' for this task. Stop work now. End the turn without calling more tools, replying or retrying. The channel will handle the handoff.';
    if (event==='PreToolUse') return {hookSpecificOutput:{hookEventName:event,permissionDecision:'deny',permissionDecisionReason:reason}};
    if (event==='PostToolUse') return {hookSpecificOutput:{hookEventName:event,additionalContext:reason}};
    if (event==='Stop' && handoff) {
      handoff(control,msg.lease_token);
      const result=state.db.prepare(`UPDATE desktop_run SET phase='yielded',last_seen=?
        WHERE project=? AND thread=? AND lease=?`).run(now,project,thread,run.lease);
      if (result.changes) audit(state,run,'yielded',now);
      return {continue:false,stopReason:'Agent Channel: task handed back to the Leader.'};
    }
  }
  let phase = 'running';
  if (!msg) phase = finalPhase(c.get(run.message),run);
  else if (event==='Stop') phase = 'missing';
  else if (event==='Interrupt') phase = 'interrupted';
  else if (event==='SessionEnd' || !matches) phase = 'detached';
  if (msg && run.phase!=='running') return;
  const remind = phase==='missing' && run.phase==='running' && !run.reminded && !input.stop_hook_active;
  const updated = state.db.prepare(`UPDATE desktop_run SET last_seen=?,phase=?,reminded=coalesce(reminded,?)
    WHERE project=? AND thread=? AND generation=? AND lease=? AND phase=?`)
    .run(now,phase,remind ? now : null,project,thread,generation,run.lease,run.phase).changes;
  if (!updated) return;
  if (phase!==run.phase) audit(state,run,phase,now);
  if (remind) {
    const operation = msg.kind==='request' ? 'reply with the actual outcome (completed, blocked or failed)' : 'ack after reading';
    return { decision:'block', reason:`Agent Channel: the current delivery is still unconfirmed. Use the original plugin command to ${operation} for project ${project}, message ${msg.id}, --attempt ${run.attempt}. Do not repeat work, guess a result or request new permissions. If already submitted or fenced, stop.` };
  }
}

export function renewRuns(state, project, c) {
  const now = c.clock();
  const rows = state.db.prepare(`SELECT r.*, a.event FROM desktop_run r LEFT JOIN desktop_activity a
    ON r.project=a.project AND r.thread=a.thread AND r.turn=a.turn AND r.generation=a.generation
    WHERE r.project=? AND r.phase='running'`).all(project);
  for (const run of rows) {
    if (state.mode(project)!=='active') return;
    const binding = state.bound(project,run.thread);
    const msg = activeMessage(c,binding,run);
    if (!msg) {
      // A crash or lost final hook must not keep a completed attempt in the maintenance loop.
      const phase = finalPhase(c.get(run.message),run);
      const updated = state.db.prepare(`UPDATE desktop_run SET phase=? WHERE project=? AND thread=?
        AND lease=? AND phase='running'`).run(phase,project,run.thread,run.lease);
      if (updated.changes) audit(state,run,phase,now);
      continue;
    }
    if (run.last_seen<now-evidenceMs || run.last_seen>now ||
        !['PreToolUse','PostToolUse','PreModelRequest','PostModelRequest'].includes(run.event) ||
        msg.lease_until-now > c.policy.leaseMs/2 || msg.lease_until>=msg.expires_at) continue;
    if (!state.db.prepare("SELECT 1 FROM desktop_run WHERE project=? AND thread=? AND lease=? AND phase='running'")
      .get(project,run.thread,run.lease)) continue;
    try {
      c.renew(binding.owner,msg.id,msg.lease_token,{progress:run.last_seen>(run.renewed??run.started)});
    } catch (error) {
      if (['LEASE_FENCED','OWNER_FENCED'].includes(error.code)) continue;
      throw error;
    }
    state.db.prepare('UPDATE desktop_run SET renewed=? WHERE project=? AND thread=? AND lease=?')
      .run(now,project,run.thread,run.lease);
    audit(state,run,'renewed',now);
  }
}

export function runtimeStatus(state,c,project,row) {
  const generation = hash(row.owner);
  const activity = state.db.prepare(`SELECT event,model,observed FROM desktop_activity
    WHERE project=? AND thread=? AND generation=?`).get(project,row.thread,generation);
  const run = state.db.prepare('SELECT * FROM desktop_run WHERE project=? AND thread=? AND generation=?')
    .get(project,row.thread,generation);
  if (activity) {
    activity.status = c.clock()-activity.observed>evidenceMs ? 'unknown' :
      ({ Stop:'idle', Interrupt:'interrupted', SessionEnd:'ended', SessionStart:'loaded' })[activity.event] ?? 'busy';
  }
  if (!run) return { activity };
  const msg = c.get(run.message);
  const phase = run.phase==='yielded' ? run.phase : !activeMessage(c,state.bound(project,row.thread),run) ? finalPhase(msg,run) :
    run.phase==='running' && (activity?.status!=='busy' || c.clock()-run.last_seen>evidenceMs) ? 'unknown' : run.phase;
  return { activity, execution:{ message:run.message,attempt:run.attempt,phase,started:run.started,
    lastSeen:run.last_seen,reminded:run.reminded,renewed:run.renewed } };
}
