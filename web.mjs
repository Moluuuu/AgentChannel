import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Channel, ChannelError } from './channel.mjs';
import { ManagedCodex } from './managed-codex.mjs';
import { listProjects, projectById } from './project-registry.mjs';

const publicRoot = fileURLToPath(new URL('./public/', import.meta.url));
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
]);
const baseHeaders = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const payload = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { ...baseHeaders, 'Content-Type': type, 'Content-Length': payload.length });
  res.end(payload);
}

function safeMessage(row) {
  return {
    cursor: row.cursor,
    id: row.id,
    sender: row.sender,
    recipient: row.recipient,
    senderMemberId: row.sender_member_id,
    recipientMemberId: row.recipient_member_id,
    senderRole: row.sender_role,
    recipientRole: row.recipient_role,
    senderModel: row.sender_model,
    recipientModel: row.recipient_model,
    senderSessionId: row.sender_session_id,
    recipientSessionId: row.recipient_session_id,
    kind: row.kind,
    subject: row.subject,
    body: row.body,
    replyTo: row.reply_to,
    parentMessageId: row.parent_message_id,
    taskId: row.task_id,
    outcome: row.outcome,
    broadcastId: row.broadcast_id,
    readAt: row.read_at,
    status: row.status,
    attempts: row.attempts,
    createdAt: row.created_at,
    ackedAt: row.acked_at,
    lastError: row.last_error,
  };
}

function snapshot(project) {
  if (!project.available) return {
    project: { id: project.id, name: project.name, databaseAvailable: false, available: false },
    members: [],
    queue: [], messages: [], broadcasts: [], events: [],
  };
  const databasePath = join(project.root, '.agent-channel', 'channel.sqlite');
  if (!existsSync(databasePath)) return {
    project: { id: project.id, name: project.name, databaseAvailable: false, available: true },
    members: [], queue: [], messages: [], broadcasts: [], events: [],
  };

  const channel = new Channel(project.root, { readOnly: true });
  try {
    channel.db.exec('BEGIN');
    const state = channel.status();
    const managed = state.schemaVersion >= 4 ? new ManagedCodex(channel).status() : { members: [], active: [], interrupts: [], controller: null };
    const controllerOnline = Boolean(managed.controller && channel.clock() - managed.controller.heartbeat_at < channel.policy.endpointTtlMs);
    const priorities = channel.db.prepare(`SELECT rowid AS cursor,* FROM messages WHERE kind='request' AND status IN ('pending','inflight','dead')
      ORDER BY (status='inflight') DESC,created_at DESC,rowid DESC LIMIT 100`).all();
    const history = new Map([...channel.messages(100), ...priorities].map(row => [row.id, row]));
    for (const entry of managed.interrupts) for (const id of [entry.target_id, entry.correction_id]) {
      if (!history.has(id)) {
        const row = channel.db.prepare('SELECT rowid AS cursor,* FROM messages WHERE id=?').get(id);
        if (row) history.set(id, row);
      }
    }
    const tasks = [...history.values()].sort((a, b) => b.created_at - a.created_at || b.cursor - a.cursor);
    const members = state.members.map(member => {
      const control = managed.members.find(item => item.member_id === member.id);
      const run = managed.active.find(item => item.member_id === member.id);
      return {
        id: member.id,
        provider: member.provider,
        role: member.role,
        sessionId: member.session_id,
        sessionName: member.session_name,
        model: member.model,
        online: member.online,
        archivedAt: member.archived_at,
        heartbeatAt: member.heartbeat_at,
        createdAt: member.created_at,
        queue: state.queue.filter(item => item.recipient_member_id === member.id),
        managed: Boolean(control),
        hostError: control?.last_error ?? null,
        run: run ? { messageId: run.message_id, turnId: run.turn_id, startedAt: run.started_at } : null,
      };
    });
    return {
      project: { id: project.id, name: project.name, databaseAvailable: true, available: true },
      members,
      queue: state.queue,
      messages: tasks.map(safeMessage),
      controllerOnline,
      interrupts: managed.interrupts.map(row => ({
        correctionId: row.correction_id, targetId: row.target_id, memberId: row.member_id,
        requestedAt: row.requested_at, acceptedAt: row.accepted_at, stoppedAt: row.stopped_at,
        correctionStartedAt: row.correction_started_at, hostStatus: row.host_status, lastError: row.last_error,
      })),
      broadcasts: channel.broadcasts(50).map(record => ({
        id: record.id,
        sender: record.sender,
        senderMemberId: record.sender_member_id,
        senderRole: record.sender_role,
        senderModel: record.sender_model,
        senderSessionId: record.sender_session_id,
        subject: record.subject,
        body: record.body,
        createdAt: record.created_at,
        deliveries: record.deliveries.map(safeMessage),
      })),
      events: channel.events(50),
    };
  } finally { channel.close(); }
}

export function createWebServer({ hubRoot = process.cwd(), port = 4173, desktop = null } = {}) {
  const hub = realpathSync(hubRoot);
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? '').toLowerCase();
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return send(res, 403, { error: 'LOCAL_HOST_ONLY' });
    let url;
    try { url = new URL(req.url ?? '/', 'http://127.0.0.1'); }
    catch { return send(res, 400, { error: 'INVALID_URL' }); }

    const worker = /^\/api\/projects\/([a-f0-9]{16})\/workers\/([a-f0-9]{32})\/(archive|restore|remove)$/.exec(url.pathname);
    if (desktop && worker && req.method === 'POST') {
      if (req.headers.origin !== `http://${host}`) return send(res, 403, { error: 'SAME_ORIGIN_REQUIRED' });
      const [, projectId, memberId, action] = worker;
      let channel;
      try {
        const project = projectById(projectId, hub);
        if (!project?.available || !existsSync(join(project.root, '.agent-channel', 'channel.sqlite')))
          return send(res, 404, { error: 'PROJECT_NOT_FOUND', message: '项目或现有通信队列不可用' });
        channel = new Channel(project.root);
        const result = action === 'remove' ? channel.unregisterSession(memberId)
          : channel.setWorkerArchived(memberId, action === 'archive');
        return send(res, 200, result);
      } catch (error) {
        if (error instanceof ChannelError) return send(res, error.code === 'SESSION_NOT_FOUND' ? 404 : 409,
          { error: error.code, message: error.message, details: error.details });
        return send(res, 503, { error: 'WORKER_MANAGEMENT_FAILED', message: '无法更新 Worker，请刷新后重试' });
      } finally { channel?.close(); }
    }

    const control = /^\/api\/projects\/([a-f0-9]{16})\/desktop$/.exec(url.pathname);
    if (desktop && control) {
      const id = control[1];
      try {
        if (req.method === 'GET') {
          if (!projectById(id, hub)) return send(res, 404, { error: 'PROJECT_NOT_FOUND' });
          return send(res, 200, {mode:desktop.mode(id),receipts:desktop.receipts(id)});
        }
        if (req.method === 'POST') {
          const mode = url.searchParams.get('mode');
          if (req.headers.origin !== `http://${host}`) return send(res,403,{error:'SAME_ORIGIN_REQUIRED'});
          if (!projectById(id,hub)) return send(res,404,{error:'PROJECT_NOT_FOUND'});
          if (!['active','done'].includes(mode)) return send(res,400,{error:'INVALID_MODE'});
          return send(res,200,{mode:desktop.setMode(id,mode)});
        }
      } catch (error) { return send(res,503,{error:error.code??'DESKTOP_CONTROL_FAILED',message:error.message}); }
    }
    if (req.method !== 'GET') return send(res, 405, { error: 'METHOD_NOT_ALLOWED' });

    if (url.pathname === '/favicon.ico') {
      res.writeHead(204, baseHeaders);
      return res.end();
    }
    if (url.pathname === '/api/projects') {
      try {
        const projects = listProjects(hub).map(project => ({
          id: project.id, name: project.name,
          available: project.available,
          databaseAvailable: existsSync(join(project.root, '.agent-channel', 'channel.sqlite')),
        }));
        return send(res, 200, { projects, desktopControl: Boolean(desktop) });
      } catch (error) { return send(res, 500, { error: error.code ?? 'PROJECT_REGISTRY_ERROR', message: error.message }); }
    }
    const match = /^\/api\/projects\/([a-f0-9]{16})\/snapshot$/.exec(url.pathname);
    if (match) {
      try {
        const project = projectById(match[1], hub);
        if (!project) return send(res, 404, { error: 'PROJECT_NOT_FOUND' });
        return send(res, 200, snapshot(project));
      } catch (error) { return send(res, 503, { error: error.code ?? 'SNAPSHOT_FAILED', message: error.message }); }
    }
    const asset = staticFiles.get(url.pathname);
    if (!asset) return send(res, 404, { error: 'NOT_FOUND' });
    try {
      const data = readFileSync(join(publicRoot, asset[0]));
      res.writeHead(200, { ...baseHeaders, 'Content-Type': asset[1], 'Content-Length': data.length });
      return res.end(data);
    } catch { return send(res, 500, { error: 'ASSET_READ_FAILED' }); }
  });
  server.maxHeadersCount = 32;
  server.requestTimeout = 5000;
  server.headersTimeout = 6000;
  return server;
}

export async function startWebServer(options = {}) {
  const port = options.port ?? 4173;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口必须为 1..65535');
  const server = createWebServer(options);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  return { server, url: `http://127.0.0.1:${address.port}` };
}
