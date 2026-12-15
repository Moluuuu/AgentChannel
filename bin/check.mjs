#!/usr/bin/env node
// Pre-install check. Only run version/help commands, without starting a service.
import { spawnSync } from 'node:child_process';

const target = process.argv[2];
const windows = process.platform === 'win32';
const checks = [];
function check(name, ok, fix) {
  checks.push(ok ? { name, ok } : { name, ok: false, fix });
}
function probe(executable, args) {
  const result = spawnSync(executable, args, {
    encoding: 'utf8', windowsHide: true, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return result.status === 0 ? result.stdout.trim() : '';
}

const nodeReady = Number(process.versions.node.split('.')[0]) >= 24;
check('Node.js ' + process.versions.node, nodeReady, '安装 Node.js 24 或更新版本，重新打开终端。');
if (target === 'pi') {
  const version = windows ? probe('cmd.exe', ['/d', '/c', 'pi --version']) : probe('pi', ['--version']);
  check('Pi', Boolean(version), '请安装 Pi 并确认 pi --version 在当前终端可用。');
} else if (target === 'desktop') {
  check('Windows', windows, 'Codex App 自动投递预览需要 Windows。');
  if (windows && nodeReady) {
    const shell = process.env.AGENT_CHANNEL_PWSH_BIN ?? 'pwsh.exe';
    check('PowerShell 7', /^PowerShell 7\./i.test(probe(shell, ['--version'])), '请安装 PowerShell 7 并确认 pwsh 可用。');
    const { binaries } = await import('../src/adapters/codex-desktop/binaries.mjs');
    try {
      const { codexBin } = binaries();
      for (const command of ['plugin', 'queue']) {
        const help = probe(codexBin, [command, '--help']);
        const flags = command === 'queue' ? ['--thread', '--message'] : ['marketplace', 'add'];
        check('codex.exe ' + command, flags.every(flag => help.includes(flag)),
          '请更新 Codex CLI，检查 codex.exe ' + command + ' --help。');
      }
    } catch (error) {
      if (error.code !== 'CODEX_BINARY_NOT_FOUND') throw error;
      check('codex.exe', false, '请安装 Codex CLI 并将 codex.exe 加入 PATH，或指定 AGENT_CHANNEL_CODEX_BIN 绝对路径。');
    }
  }
} else {
  check('target', false, 'node bin/check.mjs pi | desktop');
}
const ok = checks.every(item => item.ok);
console.log(JSON.stringify({ target, ok, checks }, null, 2));
if (!ok) process.exitCode = 1;
