# 安装与升级 Agent Channel 0.8.0

[下载 v0.8.0](https://github.com/Moluuuu/AgentChannel/releases/tag/v0.8.0) · [操作手册](operations.md) · [支持范围](STATUS.md)

使用 Node.js 24 或更新版本。Pi 和 Codex App 可以单独使用，也可以在同一台机器上混用。所有成员共享一个本机通信目录，代码工作目录可以各不相同。已有项目请先阅读下方的升级步骤。

## 选择下载文件

| 文件 | 用途 |
| --- | --- |
| `agent-channel-desktop-v0.8.0-windows.zip` | Windows Codex App 本地插件市场，包含默认页面、Hub、Relay 和 Hooks |
| `agent-channel-pi-v0.8.0.tgz` | Pi 扩展、通用状态指示器及本地 CLI |
| `SHA256SUMS` | 两个安装包的 SHA-256 摘要 |
| GitHub Source code | 源码、测试、插件构建、页面更新与数据库维护 |

从发布页下载需要的文件和校验清单，在下载目录运行 `Get-FileHash -Algorithm SHA256 <文件路径>`，逐项与 `SHA256SUMS` 核对。Linux 可使用 `sha256sum`，macOS 可使用 `shasum -a 256`。若不一致，请停止安装并重新下载。请保留解压后的安装目录。

## 首次安装 Windows Codex App 插件

使用 PowerShell 7，确认 `node --version`、`pwsh --version`、`codex plugin --help` 和 `codex queue --help` 均可运行。使用支持这些命令的 Codex App 和 Codex CLI。以下命令在 ZIP 所在目录执行。

```powershell
$market = Join-Path $env:LOCALAPPDATA 'AgentChannelPackages/desktop-0.8.0'
Expand-Archive -LiteralPath ./agent-channel-desktop-v0.8.0-windows.zip -DestinationPath $market
Test-Path (Join-Path $market '.agents/plugins/marketplace.json')
codex plugin marketplace add $market
codex plugin add agent-channel-desktop@agent-channel-local
```

1. 确认上面的路径检查返回 `True`。若技能尚未出现，刷新插件列表或在空闲后重新打开 App。
2. 在 Settings → Hooks 审阅 `agent-channel-desktop`。在 Codex App 对话里运行 `$agent-channel-desktop start`，打开 [本机控制台](http://127.0.0.1:4176/)。
3. 使用 `$agent-channel-desktop doctor` 核对版本、服务匹配情况及九个事件的启用和信任状态。自动续租还需要当前会话最近的有效活动。
4. 每台机器只需启动一个 Hub。不需要另外安装旧版 Skill、MCP 或托管服务。

## 首次安装 Pi

使用支持本项目扩展 API 的 Pi，建议从 Pi 1.10.0 开始。将包解压到持久目录，再安装其中含有 `package.json` 的 `package` 目录。

```powershell
$piRoot = Join-Path $HOME 'AgentChannelPackages/pi-0.8.0'
New-Item -ItemType Directory -Path $piRoot -Force | Out-Null
tar -xzf ./agent-channel-pi-v0.8.0.tgz -C $piRoot
pi install (Join-Path $piRoot 'package')
```

在 macOS 或 Linux 上使用相同的目录结构。

```sh
mkdir -p "$HOME/AgentChannelPackages/pi-0.8.0"
tar -xzf ./agent-channel-pi-v0.8.0.tgz -C "$HOME/AgentChannelPackages/pi-0.8.0"
pi install "$HOME/AgentChannelPackages/pi-0.8.0/package"
```

在受信任的工作区启动 Pi，或在现有空闲会话执行 `/reload`，用 `/channel version` 检查安装。避免同时加载旧的项目级扩展和全局包。碰到工具名冲突时先核对 `pi list` 及项目扩展来源，只保留一份。

## 连接与首次验收

创建一个空的本机通信目录，例如 `D:/Channels/demo`。为同一个项目选择一名 Leader，其余会话为 Worker。在各自宿主内使用下表中的命令。将示例路径替换为实际绝对路径。

| 宿主 | Leader | Worker |
| --- | --- | --- |
| Pi | `/channel connect leader --project "D:/Channels/demo"` | `/channel connect worker --project "D:/Channels/demo"` |
| Codex App | `$agent-channel-desktop connect leader --project "D:/Channels/demo"` | `$agent-channel-desktop connect worker --project "D:/Channels/demo"` |

需要 Codex 自动收件时，将该项目设为 Active。按[验收清单](acceptance.md)发送一条简单请求，核对原消息、关联回复和 Leader 的 ACK。任务由 Leader 单独验收。Done 会停止主动唤醒和活动续租，已经提交的通知仍可能到达。

## 从 v0.2.0 或其他旧版升级

1. 保留旧安装包、通信根目录和 Hub 数据目录。若配置了登录启动，先用旧入口停用。暂停派发，等正在处理的消息完成并确认，再将项目设为 Done。记录待处理数量，无需清空队列。
2. 正常退出 Pi 写入端及旧服务。新版 Hub 可用 `$agent-channel-desktop stop`。v0.2.0 的前台 `serve` 可在其终端按 Ctrl+C。对于旧后台实例，核对 4176 的监听进程及其命令行，仅停止已确认的旧版 Agent Channel 服务。不要按进程名批量结束 Node 或 Codex。
3. 解压本版本源码，在源码根目录对**每个通信根**运行 `node cli.mjs doctor --project "D:/Channels/demo"`。v5 项目按[离线迁移与回滚](operations.md#从-v5-升级与回滚)操作，保存返回的备份路径。v6 无需重复升级。更早版本先用兼容旧版升级到 v5。不要用新建空目录替代旧项目。
4. 验证历史和队列后再更换所有写入端。若旧市场专供本插件使用，先执行 `codex plugin remove agent-channel-desktop@agent-channel-local`，再执行 `codex plugin marketplace remove agent-channel-local`，然后按首次安装步骤加载新的市场目录。Pi 使用 `pi remove <原安装来源>` 移除旧包注册，再安装新版。保留独立的个人主题和本地修改，避免直接覆盖自定义目录。
5. 用新插件启动 Hub，重新审阅发生变化的 Hooks，正常恢复原会话，核对版本、绑定、历史消息与待领取数量。确认正常后按原设置恢复 Active，按需重新启用登录启动。出现 `PROJECT_BUSY` 时等待消费者退出并处理未确认的领取，不要强行覆盖数据库。
6. 只有升级后尚无新写入且原备份与项目匹配时，才可使用 `rollback` 回退队列。若新工作已经到达，请保留 v6 并向前修复。

## 后续仅更新界面

安装过 0.8.0 加载器后，从可信源码目录运行 `npm run web:update` 并刷新页面。用 `npm run web:status` 检查当前版本，必要时执行 `npm run web:rollback`。不要直接修改已安装插件内的 `public/`。详见[页面版本管理](operations.md#单独更新-4176-页面)。
