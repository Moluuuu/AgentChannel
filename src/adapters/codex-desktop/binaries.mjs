import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { ChannelError } from '../../core/channel.mjs';

export function binaries() {
  const pwshBin = process.env.AGENT_CHANNEL_PWSH_BIN ?? 'pwsh.exe';
  const codexBin = process.env.AGENT_CHANNEL_CODEX_BIN ?? spawnSync(pwshBin,[
    '-NoProfile','-NonInteractive','-Command',
    '(Get-Command codex.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source',
  ],{windowsHide:true,encoding:'utf8',timeout:10000}).stdout?.trim();
  if (!codexBin || !isAbsolute(codexBin) || !existsSync(codexBin))
    throw new ChannelError('CODEX_BINARY_NOT_FOUND','Cannot resolve Codex executable');
  return {codexBin,pwshBin};
}
