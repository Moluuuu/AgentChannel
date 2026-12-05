param(
  [Parameter(Mandatory)][guid] $ThreadId,
  [Parameter(Mandatory)][string] $CodexHome
)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace AgentChannel -Name RestartManager -MemberDefinition @'
[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
public struct UniqueProcess {
    public int Pid;
    public System.Runtime.InteropServices.ComTypes.FILETIME StartTime;
}
[System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential, CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public struct ProcessInfo {
    public UniqueProcess Process;
    [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.ByValTStr, SizeConst = 256)] public string AppName;
    [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.ByValTStr, SizeConst = 64)] public string ServiceName;
    public uint AppType, AppStatus, SessionId;
    [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.Bool)] public bool Restartable;
}
[System.Runtime.InteropServices.DllImport("rstrtmgr.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern int RmStartSession(out uint handle, int flags, System.Text.StringBuilder key);
[System.Runtime.InteropServices.DllImport("rstrtmgr.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern int RmRegisterResources(uint handle, uint count, string[] paths, uint apps, IntPtr processes, uint services, IntPtr names);
[System.Runtime.InteropServices.DllImport("rstrtmgr.dll")]
public static extern int RmGetList(uint handle, out uint needed, ref uint count, [System.Runtime.InteropServices.Out] ProcessInfo[] list, ref uint reasons);
[System.Runtime.InteropServices.DllImport("rstrtmgr.dll")]
public static extern int RmEndSession(uint handle);
'@

# Look only at the exact lock file; never open or obtain its lock.
$daemon = @(Get-CimInstance Win32_Process -Filter "Name='codex.exe'" | Where-Object {
  $_.CommandLine -match '(?:^|\s)app-server(?:\s|$)' -and
  (Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue).ProcessName -in 'ChatGPT','Codex'
})
if ($daemon.Count -ne 1) { 'unknown'; exit }
$dir = Join-Path $CodexHome 'thread-writer-locks'
$path = Join-Path $dir ($ThreadId.ToString() + '.lock')
if (-not (Test-Path -LiteralPath $dir -PathType Container)) { 'unknown'; exit }
if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { 'unloaded'; exit }

[uint32]$handle = 0
$key = [Text.StringBuilder]::new(33)
if ([AgentChannel.RestartManager]::RmStartSession([ref]$handle,0,$key) -ne 0) { 'unknown'; exit }
try {
  if ([AgentChannel.RestartManager]::RmRegisterResources($handle,1,@($path),0,[IntPtr]::Zero,0,[IntPtr]::Zero) -ne 0) { 'unknown'; exit }
  [uint32]$needed=0; [uint32]$count=0; [uint32]$reasons=0
  $code=[AgentChannel.RestartManager]::RmGetList($handle,[ref]$needed,[ref]$count,$null,[ref]$reasons)
  if ($code -eq 0 -and $needed -eq 0) { 'unloaded'; exit }
  if ($code -ne 234 -or $needed -gt 128) { 'unknown'; exit }
  $count=$needed
  $list=[AgentChannel.RestartManager+ProcessInfo[]]::new($count)
  if ([AgentChannel.RestartManager]::RmGetList($handle,[ref]$needed,[ref]$count,$list,[ref]$reasons) -ne 0) { 'unknown'; exit }
  if ($count -eq 0) { 'unloaded' } elseif ($count -eq 1 -and $list[0].Process.Pid -eq $daemon[0].ProcessId) { 'loaded' } else { 'unknown' }
} finally { [void][AgentChannel.RestartManager]::RmEndSession($handle) }
