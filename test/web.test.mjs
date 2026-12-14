import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { Channel } from '../channel.mjs';
import { ManagedCodex } from '../managed-codex.mjs';
import { listProjects, registerProject } from '../project-registry.mjs';
import { createWebServer } from '../web.mjs';

function seed(root, suffix) {
  mkdirSync(root, { recursive: true });
  const channel = new Channel(root);
  try {
    const codex = channel.connect({
      agent: 'codex', sessionId: `codex-${suffix}`, sessionName: `Leader ${suffix}`,
    });
    const pi = channel.connect({
      agent: 'pi', sessionId: `pi-${suffix}`, sessionName: `Pi session ${suffix}`,
    });
    const message = channel.send(codex.owner, {
      to: 'pi', kind: 'request', key: `request-${suffix}`,
      subject: `Subject ${suffix}`, body: `Body ${suffix}`,
    });
    const claim = channel.receive(pi.owner);
    return { owners: [codex.owner, pi.owner], lease: claim.lease_token, messageId: message.id };
  } finally { channel.close(); }
}

async function listen(t, hubRoot, desktop = null) {
  const server = createWebServer({ hubRoot, desktop });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  return server;
}

function httpCall(server, path, { method = 'GET', host = '127.0.0.1', origin } = {}) {
  const address = server.address();
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: address.port, path, method,
      headers: origin ? { host, origin } : { host } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, headers: res.headers, text, body: text ? JSON.parse(text) : null });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

function persistedCounts(root) {
  const db = new DatabaseSync(join(root, '.agent-channel', 'channel.sqlite'), { readOnly: true });
  try {
    return {
      messages: db.prepare('SELECT count(*) AS count FROM messages').get().count,
      events: db.prepare('SELECT count(*) AS count FROM events').get().count,
      members: db.prepare('SELECT id,provider,role,heartbeat_at,released FROM members ORDER BY id').all(),
    };
  } finally { db.close(); }
}

test('Desktop Web 推送变更提示且服务退出时关闭事件流', {timeout:10000}, async t=>{
  const root=mkdtempSync(join(tmpdir(),'channel-stream-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}));
  const project=registerProject(root,root);
  const server=await listen(t,root,{});
  const path=`/api/projects/${project.id}/changes`;
  assert.equal((await httpCall(server,path,{origin:'https://example.org'})).status,403);
  const response=await fetch(`http://127.0.0.1:${server.address().port}${path}`,{signal:AbortSignal.timeout(6000)});
  const reader=response.body.getReader();
  try {
    assert.equal(response.headers.get('content-type'),'text/event-stream');
    await reader.read();
    seed(root,'updates');
    assert.equal(new TextDecoder().decode((await reader.read()).value),'data: changed\n\n');
    server.endStreams();
    assert.equal((await reader.read()).done,true);
  } finally { await reader.cancel(); }
});

test('只读 API 隔离项目并隐藏 owner 与 lease 凭据', async t => {
  const base = mkdtempSync(join(tmpdir(), 'caoxiu-web-test-'));
  const hubRoot = join(base, 'hub');
  const projectRoot = join(base, 'project');
  const unregisteredRoot = join(base, 'unregistered');
  const hubData = seed(hubRoot, 'hub');
  registerProject(hubRoot, hubRoot, 'Hub project');
  const projectData = seed(projectRoot, 'project');
  seed(unregisteredRoot, 'unregistered');
  const registered = registerProject(hubRoot, projectRoot, 'Project');
  const hub = listProjects(hubRoot).find(project => project.isHub);
  const server = await listen(t, hubRoot);
  const before = [persistedCounts(hubRoot), persistedCounts(projectRoot)];
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const directory = await httpCall(server, '/api/projects');
  assert.equal(directory.status, 200);
  assert.deepEqual(directory.body.projects.map(project => project.id).sort(), [hub.id, registered.id].sort());
  assert.equal(directory.headers['cache-control'], 'no-store');

  const hubSnapshot = await httpCall(server, `/api/projects/${hub.id}/snapshot`);
  const projectSnapshot = await httpCall(server, `/api/projects/${registered.id}/snapshot`);
  const [job]=projectSnapshot.body.tasks;
  const selected=await httpCall(server,`/api/projects/${registered.id}/snapshot?task=${job.id}`);
  assert.deepEqual(selected.body.task.history.map(entry=>entry.action),['created','claimed']);
  assert.equal(selected.text.includes(projectData.lease),false);
  const wrong=await httpCall(server,`/api/projects/${hub.id}/snapshot?task=${job.id}`);
  assert.equal(wrong.body.task,null);
  assert.deepEqual([persistedCounts(hubRoot), persistedCounts(projectRoot)], before);
  assert.deepEqual(hubSnapshot.body.messages.map(message => message.body), ['Body hub']);
  assert.deepEqual(projectSnapshot.body.messages.map(message => message.body), ['Body project']);
  assert.equal(JSON.stringify(hubSnapshot.body).includes('Body unregistered'), false);
  assert.equal(JSON.stringify(projectSnapshot.body).includes('Body hub'), false);
  for (const value of [...hubData.owners, hubData.lease, ...projectData.owners, projectData.lease]) {
    assert.equal(JSON.stringify(hubSnapshot.body).includes(value), false);
    assert.equal(JSON.stringify(projectSnapshot.body).includes(value), false);
  }
  for (const snapshot of [hubSnapshot.body, projectSnapshot.body]) {
    const text = JSON.stringify(snapshot);
    assert.equal(text.includes('lease_token'), false);
    assert.equal(text.includes('lease_owner'), false);
  }
});

test('本机服务拒绝写请求和非本机 Host', async t => {
  const base = mkdtempSync(join(tmpdir(), 'caoxiu-web-boundary-'));
  const server = await listen(t, base);
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const write = await httpCall(server, '/api/projects', { method: 'POST' });
  assert.equal(write.status, 405);
  assert.equal(write.body.error, 'METHOD_NOT_ALLOWED');
  const foreignHost = await httpCall(server, '/api/projects', { host: 'outside.example' });
  assert.equal(foreignHost.status, 403);
  assert.equal(foreignHost.body.error, 'LOCAL_HOST_ONLY');
});

test('Desktop Web 管理 Worker，保留已归档历史并拒绝跨来源或删除有历史的成员', async t => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-worker-web-'));
  const project = registerProject(root, root);
  const server = await listen(t, root, {});
  const channel = new Channel(root);
  t.after(() => { channel.close(); rmSync(root, { recursive: true, force: true }); });
  const leader = channel.connect({ provider: 'pi', role: 'leader', sessionId: 'leader', sessionName: 'Lead' });
  const worker = channel.connect({ provider: 'codex', role: 'worker', sessionId: 'worker', sessionName: 'Worker' });
  const unused = channel.registerSession({ provider: 'pi', role: 'worker', sessionId: 'unused', sessionName: 'Unused' });
  const base = `/api/projects/${project.id}`;
  const host = `127.0.0.1:${server.address().port}`;
  const manage = (member, action, origin = `http://${host}`) =>
    httpCall(server, `${base}/workers/${member.memberId}/${action}`, { method: 'POST', host, origin });
  assert.equal((await manage(worker, 'archive', 'https://other.test')).status, 403);
  assert.equal((await manage(leader, 'archive')).body.error, 'WORKER_REQUIRED');
  assert.equal((await manage(worker, 'archive')).body.error, 'SESSION_ONLINE');
  const notice = channel.send(leader.owner, { toSession: worker.memberId, kind: 'notice', key: 'history', subject: 'Notice', body: 'Kept' });
  const claim = channel.receive(worker.owner);
  channel.ack(worker.owner, claim.id, claim.lease_token);
  channel.disconnect(worker.owner);
  const archive = await manage(worker, 'archive');
  assert.equal(archive.status, 200);
  const snapshot = (await httpCall(server, `${base}/snapshot`)).body;
  assert.equal(snapshot.members.find(member => member.id === worker.memberId).archivedAt, archive.body.archivedAt);
  assert.equal(snapshot.messages.find(message => message.id === notice.id).status, 'acked');
  assert.equal((await manage(worker, 'remove')).body.error, 'SESSION_HAS_HISTORY');
  assert.equal((await manage(worker, 'restore')).body.archivedAt, null);
  assert.equal((await manage(unused, 'remove')).status, 200);
  assert.equal((await httpCall(server, `${base}/snapshot`)).body.members.some(member => member.id === unused.memberId), false);
});

test('显式注册新项目会初始化隔离队列', t => {
  const base = mkdtempSync(join(tmpdir(), 'caoxiu-project-add-'));
  const hubRoot = join(base, 'hub');
  const projectRoot = join(base, 'new-project');
  mkdirSync(hubRoot, { recursive: true });
  mkdirSync(projectRoot, { recursive: true });
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const project = registerProject(hubRoot, projectRoot, 'New project');
  const db = new DatabaseSync(join(projectRoot, '.agent-channel', 'channel.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 6);
    assert.equal(db.prepare("SELECT value FROM meta WHERE key='root'").get().value, realpathSync(projectRoot));
  } finally { db.close(); }
  assert.equal(listProjects(hubRoot).some(item => item.id === project.id), true);
});

test('不可达项目保留注册项且不阻断其他项目', async t => {
  const base = mkdtempSync(join(tmpdir(), 'caoxiu-web-unavailable-'));
  const hubRoot = join(base, 'hub');
  const projectRoot = join(base, 'project');
  const movedRoot = join(base, 'project-moved');
  seed(hubRoot, 'hub');
  registerProject(hubRoot, hubRoot, 'Hub project');
  seed(projectRoot, 'unavailable');
  const registered = registerProject(hubRoot, projectRoot, 'Moved project');
  renameSync(projectRoot, movedRoot);
  const server = await listen(t, hubRoot);
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const directory = await httpCall(server, '/api/projects');
  assert.equal(directory.status, 200);
  assert.equal(directory.body.projects.find(project => project.id === listProjects(hubRoot).find(item => item.isHub).id)
    .databaseAvailable, true);
  const entry = directory.body.projects.find(project => project.id === registered.id);
  assert.equal(entry.name, 'Moved project');
  assert.equal(entry.available, false);
  assert.equal(entry.databaseAvailable, false);
  const snapshot = await httpCall(server, `/api/projects/${registered.id}/snapshot`);
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.body.project.available, false);
  assert.deepEqual(snapshot.body.messages, []);
  const hubId = listProjects(hubRoot).find(project => project.isHub).id;
  const hubSnapshot = await httpCall(server, `/api/projects/${hubId}/snapshot`);
  assert.deepEqual(hubSnapshot.body.messages.map(message => message.body), ['Body hub']);
});

test('观察台仅显示显式注册的项目，分别保留纠偏步骤且不公开控制者标记', async t => {
  const root = mkdtempSync(join(tmpdir(), 'agent-channel-web-managed-'));
  const server = await listen(t, root);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const channel = new Channel(root);
  let controlId;
  let correctionId;
  try {
    const empty = await httpCall(server, '/api/projects');
    assert.deepEqual(empty.body.projects, []);
    const leader = channel.connect({ provider: 'pi', role: 'leader', sessionId: 'leader', sessionName: 'Leader' });
    const worker = channel.registerSession({ provider: 'codex', role: 'worker', sessionId: 'worker', sessionName: 'Worker' });
    const store = new ManagedCodex(channel);
    store.configure(worker.memberId, true);
    channel.send(leader.owner, { toSession: worker.memberId, key: 'original', kind: 'request', subject: 'Original', body: 'Run' });
    controlId = store.acquire();
    const run = store.reserve(controlId, worker.memberId);
    store.started(controlId, run.id, 'test-turn');
    const correct = store.correct(leader.owner, { to: worker.memberId, turnId: 'test-turn', key: 'correct', subject: 'Correct', body: 'Fix' });
    correctionId = correct.id;
    store.interruptReceipt(controlId, correct.id);
  } finally { channel.close(); }
  const { id } = registerProject(root, root, 'Visible Project');
  const snapshot = await httpCall(server, `/api/projects/${id}/snapshot`);
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.body.controllerOnline, true);
  assert.equal(snapshot.text.includes(controlId), false);
  const step = snapshot.body.interrupts.find(entry => entry.correctionId === correctionId);
  assert.ok(step.acceptedAt);
  assert.equal(step.stoppedAt, null);
  assert.equal(step.correctionStartedAt, null);
});
