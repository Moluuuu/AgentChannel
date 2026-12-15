// npm run package [-- <new output directory>]. Never reuse an old marketplace or publish files.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const tag = 'v' + pkg.version;
const output = resolve(process.argv[2] ?? join(root, 'dist', tag));
if (!process.env.npm_execpath) throw new Error('Run npm run package');
mkdirSync(dirname(output), { recursive: true });
const stage = mkdtempSync(join(tmpdir(), 'agent-channel-pack-'));
const run = (cwd, command, args) => execFileSync(command, args, { cwd, windowsHide: true, encoding: 'utf8' });
try {
  const market = join(stage, 'market');
  const pi = join(stage, 'pi');
  const desktopName = 'agent-channel-desktop-' + tag + '-windows.zip';
  const piName = 'agent-channel-pi-' + tag + '.tgz';
  run(root, process.execPath, ['scripts/build-desktop.mjs', market]);
  if (process.platform === 'win32') {
    run(market, 'tar.exe', ['-a', '-cf', join(stage, desktopName), '.agents', 'plugins']);
  } else {
    run(market, 'zip', ['-qr', join(stage, desktopName), '.agents', 'plugins']);
  }
  for (const file of [...pkg.files, 'LICENSE']) {
    mkdirSync(dirname(join(pi, file)), { recursive:true });
    copyFileSync(join(root, file), join(pi, file));
  }
  const scripts = Object.fromEntries(Object.entries(pkg.scripts).filter(([key]) => key.startsWith('web:')));
  writeFileSync(join(pi, 'package.json'), JSON.stringify({ ...pkg, scripts }, null, 2) + '\n');
  writeFileSync(join(pi, 'README.md'), [
    '# Agent Channel ' + tag + ' · Pi',
    'Node.js 24+ · 在本目录运行 `node bin/check.mjs pi`，通过后执行 `pi install .`。',
    '在受信任的工作区打开 Pi，输入 `/channel version` 检查版本。',
    '[安装与第一次通信](https://github.com/Moluuuu/AgentChannel/blob/' + tag + '/docs/getting-started/installation.md)',
  ].join('\n\n') + '\n');
  const [archive] = JSON.parse(run(pi, process.execPath, [process.env.npm_execpath, 'pack', '--ignore-scripts', '--pack-destination', stage, '--json']));
  mkdirSync(output);
  const files = [[desktopName, desktopName], [archive.filename, piName]];
  const sums = files.map(([from, name]) => {
    const path = join(output, name);
    copyFileSync(join(stage, from), path);
    return createHash('sha256').update(readFileSync(path)).digest('hex') + '  ' + name;
  });
  writeFileSync(join(output, 'SHA256SUMS'), sums.join('\n') + '\n');
  console.log(output);
} finally {
  rmSync(stage, { recursive: true, force: true, maxRetries: 3 });
}
