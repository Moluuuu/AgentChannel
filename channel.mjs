import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { TaskBoard, migrateTasks, inboxOrder } from './tasks.mjs';

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)));
export const POLICY = JSON.parse(readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
const KINDS = ['request', 'reply', 'notice'];
const OUTCOMES = ['completed', 'blocked', 'failed'];

export class ChannelError extends Error {
  constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}
function requireValue(ok, code, message) { if (!ok) throw new ChannelError(code, message); }
function string(value, name, max = 200) {
  requireValue(typeof value === 'string' && value.trim().length > 0 && value.length <= max,
    'INVALID_INPUT', `${name} 必须是 1..${max} 字符的非空字符串`);
  return value;
}
function provider(value) {
  string(value, 'provider', 32);
  requireValue(/^[a-z][a-z0-9_-]*$/.test(value), 'INVALID_INPUT', 'provider 只能包含小写字母、数字、下划线和连字符');
  return value;
}
function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
export const ownerFingerprint = owner => digest(owner);

function localProcessState(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return 'unknown';
  try { process.kill(pid, 0); return 'alive'; }
  catch (error) { return error.code === 'ESRCH' ? 'exited' : 'unknown'; }
}

function priorProcessExited(previous, owner) {
  if (!previous || !owner || !Number.isSafeInteger(previous.pid) || previous.pid <= 0 ||
      previous.pid === process.pid || previous.ownerFingerprint !== ownerFingerprint(owner)) return false;
  return localProcessState(previous.pid) === 'exited';
}
function enableWal(db) {
  const deadline = Date.now() + 5000;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  let mode;
  let lastError;
  db.exec('PRAGMA busy_timeout=25;');
  while (Date.now() < deadline) {
    try {
      mode = db.prepare('PRAGMA journal_mode=WAL').get().journal_mode;
      if (mode === 'wal') break;
    } catch (error) {
      if (![5, 6].includes(error.errcode & 0xff)) throw error;
      lastError = error;
    }
    Atomics.wait(wait, 0, 0, Math.min(25, deadline - Date.now()));
  }
  if (mode !== 'wal') throw lastError ?? new ChannelError('WAL_UNAVAILABLE', 'SQLite 无法切换到 WAL 日志模式');
  db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
}
function memberIdFor(providerName, sessionId) {
  return createHash('sha256').update(`${providerName}\0${sessionId}`).digest('hex').slice(0, 32);
}
function message(row) {
  if (!row) return null;
  const { fingerprint, ...rest } = row;
  return rest;
}

function migrateManaged(db) {
  db.exec(`
    CREATE TABLE codex_managed (
      member_id TEXT PRIMARY KEY REFERENCES members(id), last_error TEXT
    );
    CREATE TABLE codex_controller (
      slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL, pid INTEGER NOT NULL,
      heartbeat_at INTEGER NOT NULL
    );
    CREATE TABLE codex_runs (
      message_id TEXT PRIMARY KEY REFERENCES messages(id), member_id TEXT NOT NULL REFERENCES members(id),
      turn_id TEXT, started_at INTEGER, finished_at INTEGER, host_status TEXT,
      UNIQUE(member_id,turn_id)
    );
    CREATE UNIQUE INDEX codex_one_active ON codex_runs(member_id) WHERE finished_at IS NULL;
    CREATE TABLE codex_interrupts (
      correction_id TEXT PRIMARY KEY REFERENCES messages(id), target_id TEXT NOT NULL UNIQUE REFERENCES codex_runs(message_id),
      requested_at INTEGER NOT NULL, dispatch_at INTEGER, accepted_at INTEGER,
      stopped_at INTEGER, correction_started_at INTEGER, last_error TEXT
    );
    PRAGMA user_version=4;
  `);
}

function migrateWorkerArchive(db) {
  // A Pi process opened before migration can still have the old send implementation in memory.
  db.exec(`
    ALTER TABLE members ADD COLUMN archived_at INTEGER
      CHECK(archived_at IS NULL OR (released=1 AND role='worker'));
    CREATE TRIGGER active_message_members BEFORE INSERT ON messages
      WHEN EXISTS (SELECT 1 FROM members
        WHERE id IN (NEW.sender_member_id,NEW.recipient_member_id) AND archived_at IS NOT NULL)
      BEGIN SELECT RAISE(ABORT, 'SESSION_ARCHIVED'); END;
    PRAGMA user_version=5;
  `);
}

// 同机、同一用户的协作协议。owner/lease token 用于隔离旧消费者，并非安全凭据。
export class Channel {
  constructor(root = PROJECT_ROOT, { dbPath, clock = Date.now, policy = POLICY, readOnly = false, maintenance = false } = {}) {
    requireValue(policy.schemaVersion === 1, 'CONFIG_VERSION', '通信配置 schemaVersion 必须为 1');
    for (const key of ['endpointTtlMs', 'leaseMs', 'maxHandlingMs', 'messageTtlMs', 'maxAttempts', 'maxBodyBytes', 'maxPending'])
      requireValue(Number.isSafeInteger(policy[key]) && policy[key] > 0, 'INVALID_CONFIG', `${key} 必须是正整数`);
    requireValue(Number.isSafeInteger(policy.retryBaseMs) && policy.retryBaseMs >= 0,
      'INVALID_CONFIG', 'retryBaseMs 必须是非负整数');
    this.root = realpathSync(root);
    this.clock = clock;
    this.policy = policy;
    const path = dbPath ?? join(this.root, '.agent-channel', 'channel.sqlite');
    if (!readOnly && !maintenance) mkdirSync(dirname(path), { recursive: true });
    this.db = readOnly
      ? new DatabaseSync(path, { readOnly: true, timeout: 5000 })
      : new DatabaseSync(path, { timeout: 5000 });
    this.tasks = new TaskBoard(this);
    try {
      if (readOnly || maintenance) {
        const databaseVersion = this.db.prepare('PRAGMA user_version').get().user_version;
        if (readOnly) this.db.exec('PRAGMA query_only=ON;');
        // Background maintenance must never perform a schema migration.
        if (maintenance) requireValue(databaseVersion >= 4, 'SCHEMA_VERSION', '后台结算要求 v4 或更新版本');
        requireValue([3, 4, 5, 6].includes(databaseVersion), 'SCHEMA_VERSION', '观察台支持 schema v3 至 v6；请先用当前 CLI 迁移旧项目');
        this.schemaVersion = databaseVersion;
        const saved = this.db.prepare("SELECT value FROM meta WHERE key='root'").get();
        requireValue(saved?.value === this.root, 'PROJECT_MISMATCH', '运行数据库不属于此项目路径');
        return;
      }
      enableWal(this.db);
      this.db.exec('PRAGMA foreign_keys=OFF;');
      try {
        this.tx(() => {
        const version = this.db.prepare('PRAGMA user_version').get().user_version;
        requireValue(version <= 6, 'SCHEMA_VERSION', '数据库版本较新，请使用匹配的工具');
        requireValue(version!==5,'UPGRADE_REQUIRED','v5 项目需要先停止消费者并显式执行 upgrade，旧队列保持不变');
        if (version === 0) this.db.exec(`
          CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE broadcasts (
            id TEXT PRIMARY KEY, sender TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
            idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL,
            UNIQUE(sender, idempotency_key)
          );
          CREATE TABLE endpoints (
            agent TEXT PRIMARY KEY, owner TEXT NOT NULL UNIQUE, session_id TEXT NOT NULL,
            session_name TEXT NOT NULL, heartbeat_at INTEGER NOT NULL, released INTEGER NOT NULL DEFAULT 0,
            model TEXT
          );
          CREATE TABLE messages (
            id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL,
            kind TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
            idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
            reply_to TEXT REFERENCES messages(id), outcome TEXT, broadcast_id TEXT REFERENCES broadcasts(id),
            sender_session_id TEXT, recipient_session_id TEXT,
            status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, available_at INTEGER NOT NULL,
            lease_owner TEXT, lease_token TEXT, lease_until INTEGER, handling_deadline INTEGER,
            acked_at INTEGER, last_error TEXT,
            UNIQUE(sender, idempotency_key)
          );
          CREATE UNIQUE INDEX one_reply ON messages(reply_to) WHERE kind='reply';
          CREATE INDEX inbox ON messages(recipient, status, available_at, created_at);
          CREATE INDEX broadcast_messages ON messages(broadcast_id, recipient);
          CREATE TABLE events (
            seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL,
            message_id TEXT, actor TEXT, detail TEXT NOT NULL
          );
          PRAGMA user_version=2;
        `);
        if (version === 1) this.db.exec(`
          ALTER TABLE endpoints ADD COLUMN model TEXT;
          CREATE TABLE broadcasts (
            id TEXT PRIMARY KEY, sender TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
            idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL,
            UNIQUE(sender, idempotency_key)
          );
          ALTER TABLE messages ADD COLUMN broadcast_id TEXT REFERENCES broadcasts(id);
          ALTER TABLE messages ADD COLUMN sender_session_id TEXT;
          ALTER TABLE messages ADD COLUMN recipient_session_id TEXT;
          CREATE INDEX broadcast_messages ON messages(broadcast_id, recipient);
          PRAGMA user_version=2;
        `);
        if (version < 3) this.migrateV2ToV3();
        if (version < 4) migrateManaged(this.db);
        if (version < 5) migrateWorkerArchive(this.db);
        if (version < 6) migrateTasks(this.db);
        this.schemaVersion = 6;
        const saved = this.db.prepare("SELECT value FROM meta WHERE key='root'").get();
        if (saved) requireValue(saved.value === this.root, 'PROJECT_MISMATCH', '运行数据库不属于此项目路径');
        else this.db.prepare('INSERT INTO meta VALUES (?, ?)').run('root', this.root);
        this.db.exec(`CREATE TABLE IF NOT EXISTS worker_connection (
          member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
          connection_id TEXT NOT NULL, pid INTEGER NOT NULL,
          checked_at INTEGER, busy INTEGER, requested_at INTEGER, requested_by TEXT, reason TEXT
        )`);
        });
      } finally { this.db.exec('PRAGMA foreign_keys=ON;'); }
      requireValue(this.db.prepare('PRAGMA foreign_key_check').all().length === 0,
        'SCHEMA_MIGRATION_FAILED', '迁移产生外键不一致');
    } catch (error) { this.db.close(); throw error; }
  }

  migrateV2ToV3() {
    const now = this.clock();
    const oldEndpoints = this.db.prepare('SELECT * FROM endpoints').all();
    const oldMessages = this.db.prepare('SELECT rowid AS legacy_cursor,* FROM messages ORDER BY rowid').all();
    const oldBroadcasts = this.db.prepare('SELECT * FROM broadcasts ORDER BY rowid').all();
    const endpointByProvider = new Map(oldEndpoints.map(endpoint => [endpoint.agent, endpoint]));
    const references = new Map();
    const remember = (providerName, sessionId, sessionName = null, endpoint = null, at = now) => {
      const ownerEndpoint = endpoint ?? endpointByProvider.get(providerName) ?? null;
      const actualSessionId = sessionId ?? ownerEndpoint?.session_id ?? `legacy:${providerName}`;
      const key = `${providerName}\0${actualSessionId}`;
      const current = references.get(key);
      references.set(key, {
        provider: providerName, sessionId: actualSessionId,
        sessionName: sessionName ?? ownerEndpoint?.session_name ?? current?.sessionName ?? `历史 ${providerName} session`,
        endpoint: ownerEndpoint?.session_id === actualSessionId ? ownerEndpoint : current?.endpoint ?? null,
        createdAt: Math.min(current?.createdAt ?? at, at),
      });
      return references.get(key);
    };
    for (const endpoint of oldEndpoints) remember(endpoint.agent, endpoint.session_id, endpoint.session_name, endpoint, endpoint.heartbeat_at);
    for (const row of oldMessages) {
      remember(row.sender, row.sender_session_id, null, null, row.created_at);
      remember(row.recipient, row.recipient_session_id, null, null, row.created_at);
    }
    for (const row of oldBroadcasts) {
      const delivery = oldMessages.find(messageRow => messageRow.broadcast_id === row.id);
      remember(row.sender, delivery?.sender_session_id, null, null, row.created_at);
    }

    const currentCodex = endpointByProvider.get('codex');
    const latestCodex = [...oldMessages].reverse().find(row => row.sender === 'codex' || row.recipient === 'codex');
    const legacyLeaderSessionId = latestCodex?.sender === 'codex'
      ? latestCodex.sender_session_id : latestCodex?.recipient_session_id;
    const leaderSessionId = currentCodex?.session_id ?? legacyLeaderSessionId ??
      (latestCodex ? 'legacy:codex' : null);
    this.db.exec(`
      CREATE TABLE members (
        id TEXT PRIMARY KEY, provider TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('leader','worker')),
        session_id TEXT NOT NULL, session_name TEXT NOT NULL, owner TEXT UNIQUE,
        heartbeat_at INTEGER NOT NULL, released INTEGER NOT NULL DEFAULT 1, model TEXT,
        created_at INTEGER NOT NULL, UNIQUE(provider,session_id)
      );
      CREATE UNIQUE INDEX one_project_leader ON members(role) WHERE role='leader';
      CREATE TABLE broadcasts_v3 (
        id TEXT PRIMARY KEY, sender TEXT NOT NULL, sender_member_id TEXT NOT NULL REFERENCES members(id),
        sender_role TEXT NOT NULL, sender_model TEXT, sender_session_id TEXT NOT NULL,
        subject TEXT NOT NULL, body TEXT NOT NULL, idempotency_key TEXT NOT NULL,
        fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL,
        UNIQUE(sender_member_id,idempotency_key)
      );
      CREATE TABLE messages_v3 (
        id TEXT PRIMARY KEY,
        sender TEXT NOT NULL, recipient TEXT NOT NULL,
        sender_member_id TEXT NOT NULL REFERENCES members(id), recipient_member_id TEXT NOT NULL REFERENCES members(id),
        sender_role TEXT NOT NULL, recipient_role TEXT NOT NULL, sender_model TEXT, recipient_model TEXT,
        kind TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
        idempotency_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
        reply_to TEXT REFERENCES messages_v3(id), parent_message_id TEXT REFERENCES messages_v3(id), task_id TEXT,
        outcome TEXT, broadcast_id TEXT REFERENCES broadcasts_v3(id),
        sender_session_id TEXT, recipient_session_id TEXT, read_at INTEGER,
        status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, available_at INTEGER NOT NULL,
        lease_owner TEXT, lease_token TEXT, lease_until INTEGER, handling_deadline INTEGER,
        acked_at INTEGER, last_error TEXT,
        UNIQUE(sender_member_id,idempotency_key)
      );
      CREATE UNIQUE INDEX one_reply_v3 ON messages_v3(reply_to) WHERE kind='reply';
      CREATE INDEX inbox_member ON messages_v3(recipient_member_id,status,available_at,created_at);
      CREATE INDEX task_messages ON messages_v3(task_id,created_at);
      CREATE INDEX broadcast_messages_v3 ON messages_v3(broadcast_id,recipient_member_id);
      ALTER TABLE events ADD COLUMN actor_member_id TEXT;
    `);

    const members = new Map();
    const leaderKey = leaderSessionId === null ? null : `codex\0${leaderSessionId}`;
    for (const [key, entry] of references) {
      const row = {
        id: memberIdFor(entry.provider, entry.sessionId), provider: entry.provider,
        role: key === leaderKey ? 'leader' : 'worker', sessionId: entry.sessionId,
        sessionName: entry.sessionName, owner: entry.endpoint?.owner ?? null,
        heartbeatAt: entry.endpoint?.heartbeat_at ?? entry.createdAt,
        released: entry.endpoint?.released ?? 1, model: entry.endpoint?.model ?? null,
        createdAt: entry.createdAt,
      };
      this.db.prepare(`INSERT INTO members
        (id,provider,role,session_id,session_name,owner,heartbeat_at,released,model,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(row.id, row.provider, row.role, row.sessionId, row.sessionName,
        row.owner, row.heartbeatAt, row.released, row.model, row.createdAt);
      members.set(key, row);
    }
    const memberFor = (providerName, sessionId) => members.get(`${providerName}\0${sessionId ?? endpointByProvider.get(providerName)?.session_id ?? `legacy:${providerName}`}`);
    const taskIds = new Map();
    for (const row of oldMessages) {
      const sender = memberFor(row.sender, row.sender_session_id);
      const recipient = memberFor(row.recipient, row.recipient_session_id);
      const taskId = row.kind === 'reply' ? (taskIds.get(row.reply_to) ?? row.reply_to)
        : row.kind === 'request' ? `task_${digest({ sender: sender.id, key: row.idempotency_key }).slice(0, 32)}` : null;
      if (row.kind === 'request') taskIds.set(row.id, taskId);
      const parentMessageId = row.reply_to;
      const broadcastId = row.broadcast_id;
      this.db.prepare(`INSERT INTO messages_v3
        (id,sender,recipient,sender_member_id,recipient_member_id,sender_role,recipient_role,sender_model,recipient_model,
         kind,subject,body,idempotency_key,fingerprint,reply_to,parent_message_id,task_id,outcome,broadcast_id,
         sender_session_id,recipient_session_id,read_at,status,attempts,created_at,expires_at,available_at,
         lease_owner,lease_token,lease_until,handling_deadline,acked_at,last_error)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        row.id, row.sender, row.recipient, sender.id, recipient.id, sender.role, recipient.role, null, null,
        row.kind, row.subject, row.body, row.idempotency_key,
        digest({ senderMemberId: sender.id, recipientMemberId: recipient.id, kind: row.kind,
          subject: row.subject, body: row.body, key: row.idempotency_key, replyTo: row.reply_to,
          parentMessageId, taskId, outcome: row.outcome, broadcastId }),
        row.reply_to, parentMessageId, taskId, row.outcome, row.broadcast_id,
        row.sender_session_id ?? sender.sessionId, row.recipient_session_id,
        null, row.status, row.attempts, row.created_at, row.expires_at, row.available_at,
        row.lease_owner, row.lease_token, row.lease_until, row.handling_deadline, row.acked_at, row.last_error,
      );
    }
    for (const row of oldBroadcasts) {
      const delivery = oldMessages.find(messageRow => messageRow.broadcast_id === row.id);
      const sender = memberFor(row.sender, delivery?.sender_session_id);
      this.db.prepare(`INSERT INTO broadcasts_v3
        (id,sender,sender_member_id,sender_role,sender_model,sender_session_id,subject,body,idempotency_key,fingerprint,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(row.id, row.sender, sender.id, sender.role, null,
        sender.sessionId, row.subject, row.body, row.idempotency_key,
        digest({ senderMemberId: sender.id, subject: row.subject, body: row.body, key: row.idempotency_key }), row.created_at);
    }
    this.db.exec(`
      DROP TABLE messages;
      DROP TABLE broadcasts;
      ALTER TABLE messages_v3 RENAME TO messages;
      ALTER TABLE broadcasts_v3 RENAME TO broadcasts;
      DROP TABLE endpoints;
      PRAGMA user_version=3;
    `);
  }

  close() { this.db.close(); }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  event(type, id, actor, detail = {}, actorMemberId = null) {
    this.db.prepare('INSERT INTO events(at,type,message_id,actor,detail,actor_member_id) VALUES (?,?,?,?,?,?)')
      .run(this.clock(), type, id, actor, JSON.stringify(detail), actorMemberId);
  }
  owner(token) {
    string(token, 'owner');
    const endpoint = this.db.prepare('SELECT * FROM members WHERE owner=? AND released=0').get(token);
    requireValue(endpoint, 'OWNER_FENCED', '消费者已释放或被新会话替代，请重新连接');
    this.db.prepare('UPDATE members SET heartbeat_at=? WHERE owner=?').run(this.clock(), token);
    return endpoint;
  }
  connect({ agent: legacyAgent, provider: providerValue, role, sessionId, sessionName, model = null },
    { existingOnly = false, previous, piRuntime = false } = {}) {
    const providerName = provider(providerValue ?? legacyAgent);
    string(sessionId, 'sessionId'); string(sessionName, 'sessionName');
    if (model !== null) string(model, 'model', 160);
    if (role !== undefined) requireValue(role === 'leader' || role === 'worker', 'INVALID_INPUT', 'role 必须为 leader 或 worker');
    const memberId = memberIdFor(providerName, sessionId);
    return this.tx(() => {
      const now = this.clock();
      const old = this.db.prepare('SELECT * FROM members WHERE id=?').get(memberId);
      requireValue(!existingOnly || old, 'SESSION_NOT_FOUND', '原成员已移除，请运行 /channel connect 显式接入');
      requireValue(old?.archived_at == null, 'SESSION_ARCHIVED', '该 Worker 已归档，请先恢复再接入');
      const resolvedRole = role ?? old?.role ?? (legacyAgent === 'codex' ? 'leader' : 'worker');
      requireValue(!old || old.released || now - old.heartbeat_at >= this.policy.endpointTtlMs ||
        (providerName === 'pi' && priorProcessExited(previous, old.owner)),
        'ENDPOINT_BUSY', `${sessionName} 已有存活 session，禁止抢占；先由原消费者断开或等待心跳过期`);
      requireValue(!old || old.role === resolvedRole, 'ROLE_CHANGE_REQUIRED', 'session 角色已登记；请使用 set-role 显式调整');
      if (resolvedRole === 'leader') {
        const leader = this.db.prepare("SELECT id FROM members WHERE role='leader'").get();
        requireValue(!leader || leader.id === memberId, 'LEADER_EXISTS', '项目已有 leader；请先显式调整 leader 角色');
      }
      if (old) this.db.prepare("UPDATE messages SET lease_until=? WHERE lease_owner=? AND status='inflight'")
        .run(now, old.owner);
      const owner = randomUUID();
      this.db.prepare(`INSERT INTO members
        (id,provider,role,session_id,session_name,owner,heartbeat_at,released,model,created_at)
        VALUES (?,?,?,?,?,?,?,0,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,
        session_name=excluded.session_name,heartbeat_at=excluded.heartbeat_at,released=0,
        model=excluded.model,role=excluded.role`)
        .run(memberId, providerName, resolvedRole, sessionId, sessionName, owner, now, model, old?.created_at ?? now);
      if (piRuntime && providerName === 'pi') {
        this.db.prepare(`INSERT OR REPLACE INTO worker_connection (member_id,connection_id,pid) VALUES (?,?,?)`)
          .run(memberId, ownerFingerprint(owner), process.pid);
      }
      this.event('connected', null, providerName,
        { memberId, role: resolvedRole, sessionId, sessionName, model, replaced: Boolean(old) }, memberId);
      return { memberId, provider: providerName, role: resolvedRole, owner, sessionId, sessionName, model };
    });
  }
  registerSession({ provider: providerValue, role, sessionId, sessionName, model = null }) {
    const providerName = provider(providerValue);
    requireValue(role === 'leader' || role === 'worker', 'INVALID_INPUT', 'role 必须为 leader 或 worker');
    string(sessionId, 'sessionId'); string(sessionName, 'sessionName');
    if (model !== null) string(model, 'model', 160);
    const id = memberIdFor(providerName, sessionId);
    return this.tx(() => {
      const old = this.db.prepare('SELECT * FROM members WHERE id=?').get(id);
      requireValue(old?.archived_at == null, 'SESSION_ARCHIVED', '该 Worker 已归档，请先恢复再登记');
      requireValue(!old || old.role === role, 'ROLE_CHANGE_REQUIRED', 'session 角色已登记；请使用 set-role 显式调整');
      if (role === 'leader') {
        const leader = this.db.prepare("SELECT id FROM members WHERE role='leader'").get();
        requireValue(!leader || leader.id === id, 'LEADER_EXISTS', '项目已有 leader；请先显式调整 leader 角色');
      }
      const now = this.clock();
      this.db.prepare(`INSERT INTO members
        (id,provider,role,session_id,session_name,owner,heartbeat_at,released,model,created_at)
        VALUES (?,?,?,?,?,NULL,?,1,?,?) ON CONFLICT(id) DO UPDATE SET session_name=excluded.session_name,
        model=COALESCE(excluded.model,members.model)`)
        .run(id, providerName, role, sessionId, sessionName, now, model, old?.created_at ?? now);
      this.event('session_registered', null, providerName, { memberId: id, role, sessionId, sessionName }, id);
      return { memberId: id, provider: providerName, role, sessionId, sessionName };
    });
  }
  setModel(owner, model) {
    string(model, 'model', 160);
    return this.tx(() => {
      const endpoint = this.owner(owner);
      if (endpoint.model !== model) {
        this.db.prepare('UPDATE members SET model=? WHERE owner=?').run(model, owner);
        this.event('model_changed', null, endpoint.provider,
          { memberId: endpoint.id, sessionId: endpoint.session_id, model }, endpoint.id);
      }
      return { memberId: endpoint.id, provider: endpoint.provider, role: endpoint.role, sessionId: endpoint.session_id, model };
    });
  }
  heartbeat(owner) {
    return this.tx(() => {
      const endpoint = this.owner(owner);
      return { memberId: endpoint.id, provider: endpoint.provider, role: endpoint.role, at: this.clock() };
    });
  }
  setRole(memberId, role) {
    string(memberId, 'session', 200);
    requireValue(role === 'leader' || role === 'worker', 'INVALID_INPUT', 'role 必须为 leader 或 worker');
    return this.tx(() => {
      const matches = this.db.prepare('SELECT * FROM members WHERE id=? OR session_id=?').all(memberId, memberId);
      requireValue(matches.length <= 1, 'AMBIGUOUS_SESSION', 'session ID 对应多个 provider，请使用 memberId');
      const target = matches[0];
      requireValue(target, 'SESSION_NOT_FOUND', '未找到该 session');
      requireValue(target.archived_at === null, 'SESSION_ARCHIVED', '该 Worker 已归档，请先恢复再调整角色');
      if (role === 'leader') {
        const current = this.db.prepare("SELECT * FROM members WHERE role='leader'").get();
        if (current && current.id !== target.id) {
          this.db.prepare("UPDATE members SET role='worker' WHERE id=?").run(current.id);
          this.event('role_changed', null, current.provider,
            { memberId: current.id, role: 'worker' }, current.id);
        }
      }
      this.db.prepare('UPDATE members SET role=? WHERE id=?').run(role, target.id);
      this.event('role_changed', null, target.provider, { memberId: target.id, role }, target.id);
      return { memberId: target.id, provider: target.provider, sessionId: target.session_id, role };
    });
  }
  setWorkerArchived(memberId, archived) {
    string(memberId, 'memberId');
    return this.tx(() => {
      const target = this.db.prepare('SELECT * FROM members WHERE id=?').get(memberId);
      requireValue(target, 'SESSION_NOT_FOUND', '未找到该 Worker');
      requireValue(target.role === 'worker', 'WORKER_REQUIRED', '请先交接 Leader 角色，再归档原会话');
      if ((target.archived_at !== null) === archived) return { memberId, archivedAt: target.archived_at };
      const now = this.clock();
      if (archived) {
        requireValue(target.released || now - target.heartbeat_at >= this.policy.endpointTtlMs,
          'SESSION_ONLINE', 'Worker 仍在线，请先正常断开或等待心跳过期');
        requireValue(!this.db.prepare('SELECT 1 FROM codex_managed WHERE member_id=?').get(memberId),
          'MANAGED_RECEIVER', '请先停用该 Worker 的旧版 Codex 托管');
        const counts = this.db.prepare(`SELECT status,count(*) AS count FROM messages
          WHERE status IN ('pending','inflight','held') AND (recipient_member_id=? OR (sender_member_id=? AND kind='request'))
          GROUP BY status`).all(memberId, memberId);
        if (counts.length) {
          const pending = counts.find(row => row.status === 'pending')?.count ?? 0;
          const inflight = counts.find(row => row.status === 'inflight')?.count ?? 0;
          const held = counts.find(row => row.status === 'held')?.count ?? 0;
          throw new ChannelError('SESSION_HAS_OPEN_MESSAGES', `仍有 ${pending} 条待领取、${inflight} 条未确认、${held} 条暂缓消息，请先处理`, { pending, inflight });
        }
        this.checkTransfer(memberId);
      }
      const archivedAt = archived ? now : null;
      this.db.prepare('UPDATE members SET archived_at=?, released=1, owner=NULL WHERE id=?').run(archivedAt, memberId);
      this.event(archived ? 'session_archived' : 'session_restored', null, null,
        { memberId, role: target.role, provider: target.provider, sessionName: target.session_name });
      return { memberId, archivedAt };
    });
  }
  checkTransfer(memberId) {
    if (this.schemaVersion>=6) requireValue(!this.db.prepare(
      "SELECT 1 FROM tasks WHERE state='stopping' AND json_extract(control,'$.worker')=?").get(memberId),
      'TRANSFER_PENDING','请先等待正在改派的任务完成交接');
  }
  unregisterSession(memberId) {
    string(memberId, 'memberId', 200);
    return this.tx(() => {
      const matches = this.db.prepare('SELECT * FROM members WHERE id=? OR session_id=?').all(memberId, memberId);
      requireValue(matches.length <= 1, 'AMBIGUOUS_SESSION', 'session ID 对应多个 provider，请使用 memberId');
      const target = matches[0];
      requireValue(target, 'SESSION_NOT_FOUND', '未找到该 session');
      requireValue(target.role !== 'leader', 'LEADER_CANNOT_UNREGISTER', '请先将 leader 角色交接给其他 session');
      requireValue(target.released || this.clock() - target.heartbeat_at >= this.policy.endpointTtlMs,
        'SESSION_ONLINE', 'session 仍在线，请先正常断开或等待心跳过期');
      const history = this.db.prepare(`SELECT 1 FROM messages
        WHERE sender_member_id=? OR recipient_member_id=?
        UNION ALL SELECT 1 FROM broadcasts WHERE sender_member_id=? LIMIT 1`)
        .get(target.id, target.id, target.id);
      requireValue(!history, 'SESSION_HAS_HISTORY', '该 session 已有消息历史，不能注销以保留通信记录');
      requireValue(!this.db.prepare('SELECT 1 FROM codex_managed WHERE member_id=?').get(target.id),
        'MANAGED_RECEIVER', '先停用该会话的 Codex 托管');
      this.checkTransfer(target.id);
      this.db.prepare('DELETE FROM members WHERE id=?').run(target.id);
      this.event('session_unregistered', null, target.provider, {
        memberId: target.id, role: target.role, sessionId: target.session_id, sessionName: target.session_name,
      });
      return { unregistered: true, memberId: target.id, provider: target.provider, sessionId: target.session_id };
    });
  }
  leader() {
    return this.db.prepare("SELECT id,provider,role,session_id,session_name,model FROM members WHERE role='leader'").get() ?? null;
  }
  disconnect(owner) {
    return this.tx(() => {
      const endpoint = this.owner(owner);
      this.db.prepare('UPDATE members SET released=1 WHERE owner=?').run(owner);
      this.db.prepare("UPDATE messages SET lease_until=? WHERE lease_owner=? AND status='inflight'")
        .run(this.clock(), owner);
      this.event('disconnected', null, endpoint.provider, { memberId: endpoint.id }, endpoint.id);
      return { disconnected: true };
    });
  }

  workerConnection(leaderOwner, { action, memberId, connectionId, reason }) {
    requireValue(['diagnose', 'release', 'request-disconnect'].includes(action), 'INVALID_INPUT', '无效的 Worker 连接操作');
    string(memberId, 'memberId');
    if (action !== 'diagnose') {
      string(connectionId, 'connectionId');
      reason = string(reason, 'reason', 240).trim();
    }
    return this.tx(() => {
      const leader = this.owner(leaderOwner);
      requireValue(leader.role === 'leader', 'LEADER_REQUIRED', '只有当前项目 Leader 可以管理 Worker 连接');
      const worker = this.db.prepare('SELECT * FROM members WHERE id=?').get(memberId);
      requireValue(worker?.role === 'worker' && worker.archived_at === null, 'WORKER_REQUIRED', '请选择本项目未归档的 Worker');
      const generation = worker.owner && !worker.released ? ownerFingerprint(worker.owner) : null;
      const host = generation ? this.db.prepare('SELECT * FROM worker_connection WHERE member_id=? AND connection_id=?')
        .get(memberId, generation) : null;
      const processState = host ? localProcessState(host.pid) : 'unknown';
      const now = this.clock();
      const inflight = this.workerInflight(memberId, now);
      if (action === 'diagnose') return {
        memberId, provider: worker.provider, sessionName: worker.session_name, connectionId: generation,
        released: Boolean(worker.released), heartbeatAt: worker.heartbeat_at,
        heartbeatFresh: Boolean(generation && now - worker.heartbeat_at < this.policy.endpointTtlMs),
        processState, busy: processState === 'alive' && host.checked_at !== null && now - host.checked_at < this.policy.endpointTtlMs
          ? Boolean(host.busy) : null,
        inflight, disconnectRequested: Boolean(host?.requested_at != null),
      };
      requireValue(generation === connectionId, 'WORKER_CONNECTION_CHANGED', 'Worker 连接已变化，请重新诊断');
      requireValue(host, 'WORKER_CONTROL_UNAVAILABLE', '此连接没有登记支持协作断开的本机 Pi 端点');
      const detail = { memberId, connectionId, reason };
      if (action === 'release') {
        requireValue(processState === 'exited', 'WORKER_EXIT_NOT_CONFIRMED', '无法确认旧 Pi 进程已退出，不能释放端点');
        requireValue(!inflight, 'WORKER_INFLIGHT', 'Worker 仍有有效消息租约，请等待其自然结算');
        this.db.prepare('UPDATE members SET released=1 WHERE id=?').run(memberId);
        this.event('worker_endpoint_released', null, leader.provider, detail, leader.id);
        return { memberId, released: true };
      }
      requireValue(processState === 'alive', 'WORKER_LIVE_NOT_CONFIRMED', '无法确认旧 Pi 进程正在运行，无法请求正常断开');
      if (host.requested_at === null) {
        this.db.prepare('UPDATE worker_connection SET requested_at=?,requested_by=?,reason=? WHERE member_id=?')
          .run(now, leader.id, reason, memberId);
        this.event('worker_disconnect_requested', null, leader.provider, detail, leader.id);
      }
      return { memberId, requested: true };
    });
  }

  workerInflight(memberId, now) {
    return this.db.prepare(`SELECT count(*) AS total FROM messages
      WHERE recipient_member_id=? AND status='inflight' AND lease_until>?`).get(memberId, now).total;
  }

  piCheckpoint(owner, busy) {
    return this.tx(() => {
      const worker = this.owner(owner);
      const now = this.clock();
      const generation = ownerFingerprint(owner);
      const host = this.db.prepare('SELECT requested_at,requested_by,reason FROM worker_connection WHERE member_id=? AND connection_id=?')
        .get(worker.id, generation);
      if (!host) return false;
      this.db.prepare('UPDATE worker_connection SET checked_at=?,busy=? WHERE member_id=?').run(now, Number(busy), worker.id);
      if (worker.role !== 'worker' || busy || host.requested_at === null || this.workerInflight(worker.id, now)) return false;
      this.db.prepare('UPDATE members SET released=1 WHERE id=?').run(worker.id);
      this.event('worker_disconnected_gracefully', null, worker.provider,
        { memberId: worker.id, connectionId: generation, requestedBy: host.requested_by, reason: host.reason }, worker.id);
      return true;
    });
  }
  resolveRecipient(input) {
    const reference = input.toSession ?? input.to;
    if (input.toRole !== undefined) {
      requireValue(input.toRole === 'leader' || input.toRole === 'worker', 'INVALID_INPUT', 'toRole 必须为 leader 或 worker');
      const rows = this.db.prepare('SELECT * FROM members WHERE role=? AND archived_at IS NULL ORDER BY created_at,id').all(input.toRole);
      requireValue(rows.length > 0, 'RECIPIENT_NOT_FOUND', `项目内没有 ${input.toRole} session`);
      requireValue(rows.length === 1, 'AMBIGUOUS_RECIPIENT', `${input.toRole} 对应多个 session，请指定 toSession`);
      return rows[0];
    }
    string(reference, 'toSession');
    const byId = this.db.prepare('SELECT * FROM members WHERE id=?').get(reference);
    if (byId) return byId;
    const providerName = provider(reference);
    const rows = this.db.prepare('SELECT * FROM members WHERE provider=? AND archived_at IS NULL ORDER BY created_at,id').all(providerName);
    requireValue(rows.length > 0, 'RECIPIENT_NOT_FOUND', `没有登记 provider=${providerName} 的 session`);
    requireValue(rows.length === 1, 'AMBIGUOUS_RECIPIENT', `provider=${providerName} 对应多个 session，请指定 toSession`);
    return rows[0];
  }
  validateEnvelope(sender, input) {
    const target = this.resolveRecipient(input);
    requireValue(sender.id !== target.id, 'INVALID_INPUT', '禁止自发自收');
    requireValue(KINDS.includes(input.kind), 'INVALID_INPUT', 'kind 必须为 request、notice 或 reply');
    const subject = string(input.subject, 'subject');
    const body = string(input.body, 'body', this.policy.maxBodyBytes);
    requireValue(Buffer.byteLength(body, 'utf8') <= this.policy.maxBodyBytes, 'BODY_TOO_LARGE', '消息超过字节上限');
    const key = string(input.key, 'key');
    if (input.kind === 'reply') {
      string(input.replyTo, 'replyTo');
      requireValue(OUTCOMES.includes(input.outcome), 'INVALID_INPUT', 'reply 需要 completed、blocked 或 failed 结果');
    } else requireValue(!input.replyTo && !input.outcome, 'INVALID_INPUT', '仅 reply 可携带 replyTo/outcome');
    let parent = null;
    if (input.parentMessageId) {
      parent = this.get(string(input.parentMessageId, 'parentMessageId'));
      requireValue(parent, 'PARENT_NOT_FOUND', '未找到 parentMessageId 对应的消息');
    }
    const taskId = input.taskId !== undefined ? string(input.taskId, 'taskId', 200)
      : parent?.task_id ?? (input.kind === 'request' ? `task_${digest({ sender: sender.id, key }).slice(0, 32)}` : null);
    if (parent?.task_id && taskId) requireValue(parent.task_id === taskId,
      'TASK_MISMATCH', '子消息 taskId 必须与父消息一致');
    return {
      sender: sender.provider, recipient: target.provider,
      senderMemberId: sender.id, recipientMemberId: target.id,
      senderRole: sender.role, recipientRole: target.role,
      senderModel: sender.model, recipientModel: target.model,
      senderSessionId: sender.session_id, recipientSessionId: target.session_id,
      kind: input.kind, subject, body, key, taskId,
      replyTo: input.replyTo ?? null, parentMessageId: input.parentMessageId ?? null,
      outcome: input.outcome ?? null,
    };
  }
  insert(envelope) {
    const { sender, recipient, senderMemberId, recipientMemberId, senderRole, recipientRole,
      senderModel, recipientModel, kind, subject, body, key, replyTo, parentMessageId, taskId,
      outcome, broadcastId, senderSessionId, recipientSessionId } = envelope;
    const fingerprint = digest({ senderMemberId, recipientMemberId, kind, subject, body, key,
      replyTo, parentMessageId: parentMessageId ?? replyTo ?? null, taskId: taskId ?? null,
      outcome, broadcastId: broadcastId ?? null });
    const old = this.db.prepare('SELECT * FROM messages WHERE sender_member_id=? AND idempotency_key=?')
      .get(senderMemberId, key);
    if (old) {
      requireValue(old.fingerprint === fingerprint, 'IDEMPOTENCY_CONFLICT', '同一幂等键的消息内容不同');
      return { ...message(old), duplicate: true };
    }
    requireValue(!this.db.prepare(`SELECT 1 FROM members WHERE id IN (?,?) AND archived_at IS NOT NULL`)
      .get(senderMemberId, recipientMemberId), 'SESSION_ARCHIVED', '消息涉及已归档的 Worker，请先恢复该成员');
    const pending = this.db.prepare("SELECT count(*) AS n FROM messages WHERE status IN ('pending','inflight','held')").get().n;
    requireValue(pending < this.policy.maxPending, 'QUEUE_FULL', '待处理消息已达上限，请检查消费者');
    const id = randomUUID();
    const now = this.clock();
    this.db.prepare(`INSERT INTO messages
      (id,sender,recipient,sender_member_id,recipient_member_id,sender_role,recipient_role,sender_model,recipient_model,
       kind,subject,body,idempotency_key,fingerprint,reply_to,parent_message_id,task_id,outcome,broadcast_id,
       sender_session_id,recipient_session_id,created_at,expires_at,available_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, sender, recipient, senderMemberId,
      recipientMemberId, senderRole, recipientRole, senderModel, recipientModel, kind, subject, body, key, fingerprint,
      replyTo, parentMessageId ?? replyTo ?? null, taskId, outcome, broadcastId ?? null,
      senderSessionId ?? null, recipientSessionId ?? null,
      now, now + this.policy.messageTtlMs, now);
    this.event('queued', id, sender, { recipient, recipientMemberId, kind, replyTo, taskId, broadcastId: broadcastId ?? null }, senderMemberId);
    return this.get(id);
  }
  send(owner, input) {
    return this.tx(() => {
      const endpoint = this.owner(owner);
      requireValue(input.kind !== 'reply', 'INVALID_INPUT', '关联回复请使用 reply，确保回复和确认原请求原子完成');
      requireValue(typeof input.key !== 'string' || !/^(reply|dispatch):/.test(input.key),
        'RESERVED_KEY', 'reply: 和 dispatch: 前缀保留给内部操作');
      const msg=this.insert(this.validateEnvelope(endpoint, input));
      if (!msg.duplicate && msg.kind==='request' && endpoint.role==='leader' && msg.recipient_role==='worker' &&
          !input.taskId && !input.parentMessageId &&
          !this.db.prepare('SELECT 1 FROM codex_managed WHERE member_id=?').get(msg.recipient_member_id))
        this.tasks.create(endpoint,{},msg);
      return msg;
    });
  }
  broadcast(owner, { key, subject, body }) {
    return this.tx(() => {
      const endpoint = this.owner(owner);
      string(key, 'key'); string(subject, 'subject'); string(body, 'body', this.policy.maxBodyBytes);
      requireValue(Buffer.byteLength(body, 'utf8') <= this.policy.maxBodyBytes, 'BODY_TOO_LARGE', '消息超过字节上限');
      requireValue(!key.startsWith('reply:'), 'RESERVED_KEY', 'reply: 前缀保留给关联回复');
      const fingerprint = digest({ senderMemberId: endpoint.id, subject, body, key });
      const old = this.db.prepare('SELECT * FROM broadcasts WHERE sender_member_id=? AND idempotency_key=?')
        .get(endpoint.id, key);
      if (old) {
        requireValue(old.fingerprint === fingerprint, 'IDEMPOTENCY_CONFLICT', '同一幂等键的公告内容不同');
        return this.getBroadcast(old.id);
      }
      const id = randomUUID();
      const now = this.clock();
      this.db.prepare(`INSERT INTO broadcasts
        (id,sender,sender_member_id,sender_role,sender_model,sender_session_id,subject,body,idempotency_key,fingerprint,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, endpoint.provider, endpoint.id, endpoint.role, endpoint.model,
        endpoint.session_id, subject, body, key, fingerprint, now);
      const recipients = this.db.prepare('SELECT * FROM members WHERE id<>? AND archived_at IS NULL ORDER BY created_at,id').all(endpoint.id);
      for (const recipient of recipients) {
        const envelope = this.validateEnvelope(endpoint, {
          toSession: recipient.id, kind: 'notice', key: `broadcast:${id}:${recipient.id}`, subject, body,
        });
        this.insert({ ...envelope, broadcastId: id });
      }
      this.event('broadcasted', id, endpoint.provider, { recipients: recipients.map(item => item.id) }, endpoint.id);
      return this.getBroadcast(id);
    });
  }
  retry(row, reason) {
    const dead = row.attempts >= this.policy.maxAttempts || row.expires_at <= this.clock();
    const available = this.clock() + Math.min(60000, this.policy.retryBaseMs * 2 ** Math.max(0, row.attempts - 1));
    this.db.prepare(`UPDATE messages SET status=?, available_at=?, lease_token=NULL, lease_owner=NULL,
      lease_until=NULL, handling_deadline=NULL, last_error=? WHERE id=?`)
      .run(dead ? 'dead' : 'pending', available, reason, row.id);
    const state = this.tasks.delivery(row,dead?'dead':'retry',{reason,attempt:row.attempts});
    if (state?.state!=='uncertain') this.event(dead ? 'dead' : 'retry', row.id, row.recipient, { reason, attempts: row.attempts });
  }
  settle(eligible = null) {
    const now = this.clock();
    this.tasks.expire(now,eligible);
    const expired = this.db.prepare(`SELECT * FROM messages WHERE
      ((status IN ('pending','inflight') AND expires_at<=?) OR (status='inflight' AND lease_until<=?))
      AND NOT EXISTS(SELECT 1 FROM codex_runs WHERE message_id=messages.id AND finished_at IS NULL)`).all(now, now);
    for (const row of expired) {
      if (!eligible || eligible(row)) this.retry(row, row.expires_at <= now ? 'MESSAGE_EXPIRED' : 'LEASE_EXPIRED');
    }
  }
  receive(owner, expectedMessageId = null, expectedAttempt = null) {
    return this.tx(() => {
      const endpoint = this.owner(owner);
      requireValue(!this.db.prepare('SELECT 1 FROM codex_managed WHERE member_id=?').get(endpoint.id),
        'MANAGED_RECEIVER', '此会话由 Codex Supervisor 领取，禁止手动消费');
      if (endpoint.role === 'worker' && endpoint.provider === 'pi' && this.db.prepare(`SELECT 1 FROM worker_connection
        WHERE member_id=? AND connection_id=? AND requested_at IS NOT NULL`).get(endpoint.id, ownerFingerprint(owner))) return null;
      this.settle();
      const active = this.db.prepare("SELECT id FROM messages WHERE recipient_member_id=? AND status='inflight'").get(endpoint.id);
      if (active) return null;
      const row = this.db.prepare(`SELECT * FROM messages WHERE recipient_member_id=? AND status='pending' AND available_at<=?
        ORDER BY ${inboxOrder(this)} LIMIT 1`).get(endpoint.id, this.clock());
      if (!row || (expectedMessageId !== null && row.id !== expectedMessageId) ||
        (expectedAttempt !== null && row.attempts + 1 !== expectedAttempt)) return null;
      const now = this.clock();
      this.db.prepare(`UPDATE messages SET status='inflight',attempts=attempts+1,lease_owner=?,lease_token=?,
        lease_until=?,handling_deadline=?,recipient_session_id=? WHERE id=?`).run(owner, randomUUID(),
        Math.min(now + this.policy.leaseMs, now + this.policy.maxHandlingMs, row.expires_at),
        Math.min(now + this.policy.maxHandlingMs, row.expires_at), endpoint.session_id, row.id);
      this.tasks.delivery(row,'claimed',{attempt:row.attempts+1});
      this.event('claimed', row.id, endpoint.provider,
        { attempt: row.attempts + 1, memberId: endpoint.id, sessionId: endpoint.session_id, sessionName: endpoint.session_name }, endpoint.id);
      return this.get(row.id);
    });
  }
  recover(owner, id = null) {
    if (id !== null) string(id, 'id');
    return this.tx(() => {
      const endpoint = this.owner(owner);
      requireValue(!this.db.prepare('SELECT 1 FROM codex_managed WHERE member_id=?').get(endpoint.id),
        'MANAGED_RECEIVER', '此会话由 Codex Supervisor 领取，禁止手动消费');
      this.settle();
      const row = this.db.prepare("SELECT * FROM messages WHERE recipient_member_id=? AND status='inflight'").get(endpoint.id);
      if (!row || row.lease_owner !== owner || (id !== null && row.id !== id)) return null;
      this.claim(endpoint, owner, row.id, row.lease_token);
      return message(row);
    });
  }
  async wait(owner, { timeoutMs = 30000, pollMs = 1000 } = {}) {
    requireValue(Number.isInteger(timeoutMs) && timeoutMs >= 0 && timeoutMs <= 300000,
      'INVALID_INPUT', 'timeoutMs 必须为 0..300000');
    requireValue(Number.isInteger(pollMs) && pollMs >= 100 && pollMs <= 5000,
      'INVALID_INPUT', 'pollMs 必须为 100..5000');
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const item = this.receive(owner);
      if (item) return item;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      await delay(Math.min(pollMs, remaining));
    }
  }
  claim(endpoint, owner, id, token) {
    string(id, 'id'); string(token, 'leaseToken');
    const row = this.db.prepare('SELECT * FROM messages WHERE id=?').get(id);
    const now = this.clock();
    const failed = [];
    if (!row) failed.push('message_missing');
    else {
      if (row.status !== 'inflight') failed.push('status');
      if (row.recipient_member_id !== endpoint.id) failed.push('recipient');
      if (row.lease_owner !== owner) failed.push('owner');
      if (row.lease_token !== token) failed.push('token');
      if (row.lease_until <= now) failed.push('lease_expired');
      if (row.handling_deadline <= now) failed.push('handling_expired');
      if (row.expires_at <= now) failed.push('message_expired');
    }
    if (failed.length > 0) {
      const activeRun = this.db.prepare('SELECT 1 FROM codex_runs WHERE message_id=? AND finished_at IS NULL').get(id);
      throw new ChannelError('LEASE_FENCED',
        `消息租约已失效 (${failed.join(',') || 'unknown'})；请重新领取`, {
          messageId: id,
          memberId: endpoint.id,
          provider: endpoint.provider,
          role: endpoint.role,
          failureReasons: failed,
          observedAt: now,
          message: row ? {
            status: row.status,
            attempts: row.attempts,
            recipientMatches: row.recipient_member_id === endpoint.id,
            ownerMatches: row.lease_owner === owner,
            leaseTokenMatches: row.lease_token === token,
            leaseRemainingMs: row.lease_until === null ? null : row.lease_until - now,
            handlingRemainingMs: row.handling_deadline === null ? null : row.handling_deadline - now,
            messageRemainingMs: row.expires_at - now,
            activeManagedRun: Boolean(activeRun),
          } : null,
        });
    }
    return row;
  }
  renew(owner, id, token, { progress = false } = {}) {
    return this.tx(() => {
      const row = this.claim(this.owner(owner), owner, id, token);
      const now = this.clock();
      const deadline = progress ? Math.min(row.expires_at, now + this.policy.maxHandlingMs) : row.handling_deadline;
      const until = Math.min(now + this.policy.leaseMs, deadline);
      this.db.prepare('UPDATE messages SET lease_until=?,handling_deadline=? WHERE id=?').run(until, deadline, id);
      return { id, leaseUntil: until };
    });
  }
  ack(owner, id, token) {
    return this.tx(() => {
      const endpoint = this.owner(owner);
      const old = this.get(id);
      if (old?.status === 'acked' && old.lease_owner === owner && old.lease_token === token) {
        requireValue(old.kind !== 'request', 'REPLY_REQUIRED', '请求必须通过关联回复完成');
        return old;
      }
      const row = this.claim(endpoint, owner, id, token);
      requireValue(row.kind !== 'request', 'REPLY_REQUIRED', '请求必须通过关联回复完成');
      this.markAcked(row);
      return this.get(id);
    });
  }
  markRead(owner, id, token) {
    return this.tx(() => {
      const endpoint = this.owner(owner);
      const row = this.claim(endpoint, owner, id, token);
      if (row.read_at === null) {
        const at = this.clock();
        this.db.prepare('UPDATE messages SET read_at=? WHERE id=?').run(at, id);
        this.event('read', id, endpoint.provider, { memberId: endpoint.id }, endpoint.id);
      }
      return this.get(id);
    });
  }
  markAcked(row) {
    const at = this.clock();
    this.db.prepare("UPDATE messages SET status='acked',acked_at=? WHERE id=?").run(at, row.id);
    this.event('acked', row.id, row.recipient, { recipientMemberId: row.recipient_member_id }, row.recipient_member_id);
  }
  reply(owner, id, token, { body, outcome }) {
    return this.tx(() => {
      const endpoint = this.owner(owner);
      const original = this.get(id);
      requireValue(original?.kind === 'request', 'INVALID_INPUT', '仅 request 可产生关联回复，reply 不再触发回声');
      const envelope = this.validateEnvelope(endpoint, {
        toSession: original.sender_member_id, kind: 'reply', subject: original.subject, body,
        key: `reply:${id}`, replyTo: id, outcome, taskId: original.task_id, parentMessageId: id,
      });
      if (original.status === 'acked' && original.lease_owner === owner && original.lease_token === token) {
        const existing = this.db.prepare("SELECT id FROM messages WHERE kind='reply' AND reply_to=?").get(id);
        requireValue(existing, 'REPLY_MISSING', '请求已确认但没有关联回复，不能使用旧租约创建结果');
        return this.insert(envelope);
      }
      const row = this.claim(endpoint, owner, id, token);
      this.markAcked(row);
      const reply=this.insert(envelope);
      this.tasks.delivery(row,'reply',reply);
      return reply;
    });
  }
  nack(owner, id, token, reason) {
    string(reason, 'reason', 1000);
    return this.tx(() => {
      const row = this.claim(this.owner(owner), owner, id, token);
      this.retry(row, reason);
      return this.get(id);
    });
  }
  get(id) { string(id, 'id'); return message(this.db.prepare('SELECT * FROM messages WHERE id=?').get(id)); }
  messages(limit = 100, before = null) {
    requireValue(Number.isInteger(limit) && limit > 0 && limit <= 100, 'INVALID_INPUT', 'limit 为 1..100');
    if (before !== null) requireValue(Number.isSafeInteger(before) && before > 0, 'INVALID_INPUT', 'before 必须为正整数');
    const rows = before === null
      ? this.db.prepare('SELECT rowid AS cursor,* FROM messages ORDER BY rowid DESC LIMIT ?').all(limit)
      : this.db.prepare('SELECT rowid AS cursor,* FROM messages WHERE rowid<? ORDER BY rowid DESC LIMIT ?').all(before, limit);
    return rows.map(message);
  }
  getBroadcast(id) {
    string(id, 'id');
    const row = this.db.prepare('SELECT * FROM broadcasts WHERE id=?').get(id);
    if (!row) return null;
    const { fingerprint, ...record } = row;
    record.deliveries = this.db.prepare('SELECT * FROM messages WHERE broadcast_id=? ORDER BY recipient_member_id')
      .all(id).map(message);
    return record;
  }
  broadcasts(limit = 100) {
    requireValue(Number.isInteger(limit) && limit > 0 && limit <= 100, 'INVALID_INPUT', 'limit 为 1..100');
    return this.db.prepare('SELECT id FROM broadcasts ORDER BY created_at DESC,rowid DESC LIMIT ?')
      .all(limit).map(row => this.getBroadcast(row.id));
  }
  inbox(session, limit = 20) {
    requireValue(Number.isInteger(limit) && limit > 0 && limit <= 100, 'INVALID_INPUT', 'limit 为 1..100');
    const target = this.resolveRecipient({ toSession: session });
    return this.db.prepare('SELECT * FROM messages WHERE recipient_member_id=? ORDER BY created_at DESC,rowid DESC LIMIT ?')
      .all(target.id, limit).map(message);
  }
  status() {
    const archiveColumn = this.schemaVersion >= 5 ? 'archived_at' : 'NULL AS archived_at';
    const members = this.db.prepare(`SELECT id,provider,role,session_id,session_name,heartbeat_at,released,model,created_at,${archiveColumn}
      FROM members ORDER BY role,created_at,id`).all()
      .map(row => ({ ...row, online: !row.released && this.clock() - row.heartbeat_at < this.policy.endpointTtlMs }));
    return {
      schemaVersion: this.schemaVersion, root: this.root, leader: members.find(member => member.role === 'leader') ?? null,
      members,
      queue: this.db.prepare(`SELECT recipient_member_id,recipient,recipient_role,status,count(*) AS count
        FROM messages GROUP BY recipient_member_id,status ORDER BY recipient_member_id,status`).all(),
    };
  }
  events(limit = 50) {
    requireValue(Number.isInteger(limit) && limit > 0 && limit <= 1000, 'INVALID_INPUT', 'limit 为 1..1000');
    return this.db.prepare('SELECT * FROM events ORDER BY seq DESC LIMIT ?').all(limit)
      .map(row => ({ ...row, detail: JSON.parse(row.detail) }));
  }
}
