import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChannelError } from '../../core/channel.mjs';

// One explicitly managed Startup shortcut per user and hub. No elevation or stored credentials.
const script=`
$ErrorActionPreference='Stop'
$folder=[Environment]::GetFolderPath('Startup')
$path=Join-Path $folder ($env:AC_SHORTCUT+'.lnk')
$present=Test-Path -LiteralPath $path
$link=(New-Object -ComObject WScript.Shell).CreateShortcut($path)
$matchesEntry=$present -and $link.TargetPath -eq $env:AC_NODE -and $link.Arguments -ceq $env:AC_ARGS
if ($present -and !$matchesEntry -and $env:AC_ACTION -ne 'status') { throw 'Shortcut belongs to another installation' }
if ($env:AC_ACTION -eq 'enable' -and !$present) {
  $link.TargetPath=$env:AC_NODE
  $link.Arguments=$env:AC_ARGS
  $link.WorkingDirectory=Split-Path $env:AC_NODE
  $link.Description='Agent Channel local Hub'
  $link.WindowStyle=7
  $link.Save()
  $present=Test-Path -LiteralPath $path
  $matchesEntry=$present
}
if ($env:AC_ACTION -eq 'disable' -and $matchesEntry) {
  Remove-Item -LiteralPath $path
  $present=$false
  $matchesEntry=$false
}
@{enabled=$matchesEntry;conflict=($present -and !$matchesEntry)} | ConvertTo-Json -Compress
`;

export function login(action,hub,port) {
  if (!['plan','status','enable','disable'].includes(action) || !isAbsolute(hub) || !Number.isInteger(port) || port<1 || port>65535)
    throw new ChannelError('INVALID_INPUT','login plan|status|enable|disable with an absolute hub and valid port');
  hub=resolve(hub);
  const entry=fileURLToPath(new URL('./entry.mjs',import.meta.url));
  if (/["\r\n]/.test(hub+entry) || hub.endsWith('\\')) throw new ChannelError('INVALID_HUB','Invalid login path');
  const name='Agent Channel '+createHash('sha256').update(hub.toLowerCase()).digest('hex').slice(0,12);
  const args='"'+entry+'" --hub "'+hub+'" --port '+port+' start';
  const plan={name,entry,hub,port,supported:process.platform==='win32'};
  if (action==='plan' || !plan.supported && action==='status') return plan;
  if (!plan.supported) throw new ChannelError('UNSUPPORTED_PLATFORM','Login shortcuts require Windows.');
  const result=spawnSync(process.env.AGENT_CHANNEL_PWSH_BIN??'pwsh.exe',
    ['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true,timeout:10000,
      env:{...process.env,AC_NODE:process.execPath,AC_ARGS:args,AC_SHORTCUT:name,AC_ACTION:action}});
  if (result.status!==0) throw new ChannelError('LOGIN_FAILED','Check PowerShell 7 and existing Startup shortcut ownership.');
  return {...plan,...JSON.parse(result.stdout)};
}
