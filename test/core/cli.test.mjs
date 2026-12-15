import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cliPath = fileURLToPath(new URL('../../bin/agent-channel.mjs', import.meta.url));
const tempDir = realpathSync(tmpdir());

function fixture(t) {
  const root = mkdtempSync(join(tempDir, 'agent-channel-cli-'));
  t.after(() => {
    const target = realpathSync(root);
    assert.equal(dirname(target), tempDir);
    rmSync(target, { recursive: true, force: true });
  });
  const a = join(root, 'project A');
  const b = join(root, 'project B');
  mkdirSync(a);
  mkdirSync(b);

  function run(command, args, errorCode) {
    const result = spawnSync(process.execPath, [cliPath, command, ...args], {
      cwd: b, encoding: 'utf8', timeout: 10000, windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.status, errorCode ? 1 : 0, result.stderr);
    if (errorCode) {
      const output = JSON.parse(result.stderr.trim().split('\n').at(-1));
      assert.equal(output.ok, false);
      assert.equal(output.error.code, errorCode);
      return output.error;
    }
    const output = JSON.parse(result.stdout);
    assert.equal(output.ok, true);
    return output.result;
  }

  const call = (project, command, ...args) => run(command, ['--project-root', project, ...args]);
  return { a, b, run, call };
}

const identity = (session, role) => ['--provider', 'codex', '--session', session, '--role', role,
  '--name', `Codex ${session}`, '--model', 'test/codex'];
const owner = connection => ['--owner', connection.owner];
const lease = item => ['--id', item.id, '--lease', item.lease_token];

test('Codex CLI 跨进程接入、隔离、恢复领取、关联回复和确认', { timeout: 30000 }, t => {
  const { a, b, call, run } = fixture(t);
  const leader = call(a, 'connect', ...identity('session-leader', 'leader'));
  const worker = call(a, 'register', ...identity('session-worker', 'worker'));
  const otherWorker = call(a, 'connect', ...identity('session-unrelated', 'worker'));
  const workerB = call(b, 'connect', ...identity('session-worker', 'worker'));
  assert.equal(workerB.memberId, worker.memberId);
  const aStatus = call(a, 'status');
  assert.equal(aStatus.root, realpathSync(a));
  assert.equal(aStatus.leader.id, leader.memberId);
  assert.equal(aStatus.leader.model, 'test/codex');

  const requestArgs = [...owner(leader), '--to-session', worker.memberId, '--kind', 'request',
    '--key', 'cli-roundtrip-1', '--subject', '验收请求', '--body', '只做通道测试'];
  const request = call(a, 'send', ...requestArgs);
  assert.equal(call(a, 'send', ...requestArgs).id, request.id);
  const pending = call(a, 'inbox', '--session', worker.memberId);
  assert.deepEqual(pending.map(m => [m.id, m.status, m.attempts]), [[request.id, 'pending', 0]]);
  assert.equal(call(a, 'receive', ...owner(otherWorker)), null);
  assert.equal(call(b, 'receive', ...owner(workerB)), null);
  run('receive', ['--project-root', b, ...owner(leader)], 'OWNER_FENCED');

  const connected = call(a, 'connect', ...identity('session-worker', 'worker'));
  assert.equal(connected.memberId, worker.memberId);
  const claimed = call(a, 'wait', ...owner(connected), '--timeout-ms', '1000');
  assert.equal(claimed.id, request.id);
  assert.equal(claimed.body, '只做通道测试');
  const read = call(a, 'read', ...owner(connected), ...lease(claimed));
  assert.ok(read.read_at);
  assert.equal(read.acked_at, null);
  const recovered = call(a, 'recover', ...owner(connected));
  assert.deepEqual(lease(recovered), lease(claimed));
  assert.equal(recovered.read_at, read.read_at);
  run('ack', ['--project-root', a, ...owner(connected), ...lease(recovered)], 'REPLY_REQUIRED');

  const replyArgs = [...owner(connected), ...lease(recovered), '--outcome', 'completed', '--body', '已完成验收'];
  const reply = call(a, 'reply', ...replyArgs);
  assert.equal(call(a, 'reply', ...replyArgs).id, reply.id);
  assert.ok(call(a, 'get', '--id', request.id).acked_at);
  const answer = call(a, 'wait', ...owner(leader), '--timeout-ms', '1000');
  assert.deepEqual([answer.id, answer.reply_to, answer.outcome, answer.body],
    [reply.id, request.id, 'completed', '已完成验收']);
  const answerRead = call(a, 'read', ...owner(leader), ...lease(answer));
  assert.ok(answerRead.read_at);
  assert.equal(answerRead.acked_at, null);
  const recoveredAnswer = call(a, 'recover', ...owner(leader));
  assert.deepEqual(lease(recoveredAnswer), lease(answer));
  assert.equal(recoveredAnswer.read_at, answerRead.read_at);
  assert.equal(call(a, 'ack', ...owner(leader), ...lease(recoveredAnswer)).status, 'acked');
  assert.equal(call(a, 'receive', ...owner(leader)), null);
  assert.equal(call(a, 'wait', ...owner(leader), '--timeout-ms', '0'), null);

  call(a, 'disconnect', ...owner(connected));
  const reconnected = call(a, 'connect', ...identity('session-worker', 'worker'));
  assert.equal(reconnected.memberId, connected.memberId);
  run('receive', ['--project-root', a, ...owner(connected)], 'OWNER_FENCED');
});

test('CLI 将 LEASE_FENCED 原因结构化输出且不泄露 owner 或 lease token', t => {
  const { a, call, run } = fixture(t);
  const leader = call(a, 'connect', ...identity('diagnostic-leader', 'leader'));
  const worker = call(a, 'connect', ...identity('diagnostic-worker', 'worker'));
  call(a, 'send', ...owner(worker), '--to-role', 'leader', '--kind', 'notice', '--key', 'lease-diagnostic',
    '--subject', '租约诊断', '--body', '检查 fencing 结构化输出');
  const claimed = call(a, 'wait', ...owner(leader), '--timeout-ms', '1000');
  const error = run('read', ['--project-root', a, ...owner(leader), '--id', claimed.id,
    '--lease', 'deliberately-wrong-token'], 'LEASE_FENCED');

  assert.deepEqual(error.details.failureReasons, ['token']);
  assert.equal(error.details.messageId, claimed.id);
  assert.equal(error.details.message.leaseTokenMatches, false);
  assert.equal(error.details.message.ownerMatches, true);
  assert.ok(error.details.message.leaseRemainingMs > 0);
  const serialized = JSON.stringify(error);
  assert.equal(serialized.includes(leader.owner), false);
  assert.equal(serialized.includes(claimed.lease_token), false);
  assert.equal(serialized.includes('deliberately-wrong-token'), false);
});

test('CLI 拒绝相对项目路径及 hub 命令的队列选项', t => {
  const { b, run } = fixture(t);
  run('status', ['--project-root', '.'], 'INVALID_INPUT');
  if (process.platform === 'win32') run('status', ['--project-root', '\\project'], 'INVALID_INPUT');
  for (const command of ['web', 'project-add', 'project-remove'])
    run(command, ['--project-root', b], 'INVALID_INPUT');
  assert.equal(existsSync(join(b, '.agent-channel')), false);
});

test('CLI 未指定项目根目录时拒绝通信命令', t => {
  const { b, run } = fixture(t);
  run('status', [], 'INVALID_INPUT');
  assert.equal(existsSync(join(b, '.agent-channel')), false);
});

test('Retired commands fail before creating a project queue', t => {
  const { a, run } = fixture(t);
  run('supervise', ['--project', a], 'INVALID_COMMAND');
  assert.equal(run('doctor', ['--project', a]).state, 'uninitialized');
});
