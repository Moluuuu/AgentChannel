// Keep the package allowlist and the Hub's runtime fingerprint in sync.
export const desktopFiles = [
  'src/core/channel.mjs', 'src/core/tasks.mjs', 'src/core/maintenance.mjs',
  'src/core/registry.mjs', 'src/core/defaults.json', 'src/web/server.mjs', 'src/web/assets.mjs',
  ...['files.mjs', 'binaries.mjs', 'entry.mjs', 'hub.mjs', 'relay.mjs', 'runtime.mjs', 'login.mjs', 'thread-state.ps1']
    .map(name => 'src/adapters/codex-desktop/' + name),
];
export const hookFile = 'src/adapters/codex-desktop/hook.mjs';
