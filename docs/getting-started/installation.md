# 安装 Agent Channel

先让每个工具都能独立完成一次普通对话。Agent Channel 负责在本机传递任务，模型和登录由 Pi 或 Codex 自己管理。

首次安装请从 [v0.9.1 发布页](https://github.com/Moluuuu/AgentChannel/releases/tag/v0.9.1) 下载对应安装包和 `SHA256SUMS`。已有项目请先看[升级与备份](upgrading.md)。

| 想怎么用 | 需要下载 | 安装步骤 |
| --- | --- | --- |
| Pi 和 Pi | `agent-channel-pi-v0.9.1.tgz` | [安装 Pi 扩展](#pi) |
| 两个 Windows Codex App 对话 | `agent-channel-desktop-v0.9.1-windows.zip` | [安装 Codex 插件](#codex-app) |
| Pi 和 Windows Codex App | 上述两个文件 | 两端各安装一次 |

## 准备环境

安装 [Node.js 24 或更新版本](https://nodejs.org/)，打开新终端执行 `node --version`。在下载目录核对安装包的 SHA-256 与同一版本 `SHA256SUMS` 中的值。校验不通过请停止安装。

- Windows 在 PowerShell 运行 `Get-FileHash -Algorithm SHA256 ./agent-channel-*`。
- Linux 使用 `sha256sum agent-channel-*`，macOS 使用 `shasum -a 256 agent-channel-*`。

下方各组命令都从下载目录开始。安装完成后保留解压目录。预检返回 `ok: false` 时，按 `fix` 中的提示处理后重试。

## Pi

先安装 [Pi](https://pi.dev/)，用 `pi --version` 检查版本。建议使用 Pi 1.10.0 或支持回合结束事件的兼容版本。仅使用 Pi 可以跳过整个 Codex 部分。

**Windows PowerShell**

```powershell
$piRoot = Join-Path $HOME 'AgentChannelPackages/pi-0.9.1'
New-Item -ItemType Directory -Path $piRoot -ErrorAction Stop | Out-Null
tar -xzf ./agent-channel-pi-v0.9.1.tgz -C $piRoot
if ($LASTEXITCODE) { throw '解压失败' }
node (Join-Path $piRoot 'package/bin/check.mjs') pi
```

**macOS 和 Linux**

```sh
dest="$HOME/AgentChannelPackages/pi-0.9.1"
mkdir -p "$HOME/AgentChannelPackages" && mkdir "$dest" &&
  tar -xzf ./agent-channel-pi-v0.9.1.tgz -C "$dest" &&
  node "$dest/package/bin/check.mjs" pi
```

**注册扩展**　预检通过后，在同一终端运行对应命令。升级用户请先按[升级步骤](upgrading.md)取消旧注册。

| 终端 | 命令 |
| --- | --- |
| PowerShell | `pi install (Join-Path $piRoot 'package')` |
| macOS / Linux | `pi install "$dest/package"` |

在受信任的工作区启动 Pi，或在空闲会话执行 `/reload`。输入 `/channel version`，核对 `version` 为 `0.9.1`、`schema` 为 `6`、`piDelivery` 为 `settled-v2`。如遇同名工具冲突，用 `pi list` 核对全局和项目级来源，只保留一份扩展。

使用 Antigravity ACP 时，先确认桥接扩展能调用 Pi 的通道工具。遇到空参数提示请看[工具参数格式](../reference/pi.md#通过-antigravity-acp-调用工具)。

## Codex App

自动收件目前为 Windows 预览。安装 [PowerShell 7](https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-windows)、[Codex App](https://developers.openai.com/codex/app/) 以及支持插件和消息队列的 [Codex CLI](https://developers.openai.com/codex/cli/)。日常协作可以一直使用 App。

在 PowerShell 7 里执行以下命令。预检和后台服务使用相同的 `codex.exe` 查找逻辑。

```powershell
$market = Join-Path $env:LOCALAPPDATA 'AgentChannelPackages/desktop-0.9.1'
Expand-Archive -LiteralPath ./agent-channel-desktop-v0.9.1-windows.zip -DestinationPath $market -ErrorAction Stop
node (Join-Path $market 'plugins/agent-channel-desktop/bin/check.mjs') desktop
if ($LASTEXITCODE) { throw '请先修复上面的环境问题' }
$codexBin = if ($env:AGENT_CHANNEL_CODEX_BIN) { $env:AGENT_CHANNEL_CODEX_BIN } else { (Get-Command codex.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source }
& $codexBin plugin marketplace add $market
if ($LASTEXITCODE) { throw '注册市场失败' }
& $codexBin plugin add agent-channel-desktop@agent-channel-local
```

1. 打开 Codex App 的 **Settings → Hooks**，审阅 `agent-channel-desktop` 后再信任。技能列表尚未更新时，先刷新列表，必要时等任务结束后重开 App。
2. 在 App 对话里输入 `$agent-channel-desktop start`。每台电脑启动一次即可。打开[本地看板](http://127.0.0.1:4176/)，新用户此时可能还没有项目。
3. 在同一对话输入 `$agent-channel-desktop doctor`。核对版本、`matched: true` 和 9 个 Hook 事件的启用与信任状态。第一次接入前没有活动记录属于正常情况。

**下一步 → [连接两个会话，收发第一条消息](first-message.md)**

遇到无法启动、命令找不到或版本冲突，请看[故障排查](../guides/troubleshooting.md)。
