# Agent Channel

[![CI](https://github.com/Moluuuu/AgentChannel/actions/workflows/ci.yml/badge.svg)](https://github.com/Moluuuu/AgentChannel/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Moluuuu/AgentChannel)](https://github.com/Moluuuu/AgentChannel/releases/latest)
[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Agent Channel 是面向 Pi、Codex 及未来 agent harness 的本地持久通信工具。每个项目由明确的绝对根目录隔离；一个项目最多有一个 leader，可由 Pi 或 Codex session 担任，其他 session 均为 worker。leader 与 provider 无关，同一项目不可能同时有 Pi 和 Codex 两个 leader。消息、已读/确认状态和审计持久化到项目的 `.agent-channel/channel.sqlite`。

Pi 扩展和 Codex App 插件共用 SQLite 队列，支持两个宿主之间的四种消息方向。Web 控制台用于查看项目、任务和回执，也可管理 Worker。Windows 上的 Codex App 自动投递属于预览功能。显式收件和独立 App Server 托管可按需使用。查看[支持范围](docs/STATUS.md)、[贡献指南](CONTRIBUTING.md)和[安全政策](SECURITY.md)。

## Agent Channel 0.8.0

[下载正式版](https://github.com/Moluuuu/AgentChannel/releases/tag/v0.8.0) · [安装与升级](docs/installation.md) · [操作手册](docs/operations.md) · [更新日志](CHANGELOG.md)

**从 v0.2.0 升级时，先按[迁移步骤](docs/operations.md#从-v5-升级与回滚)离线升级每个 v5 队列，再启动新版写入端。** 新项目可直接安装。Pi 与 Codex App 共用任务、优先级、依赖、纠偏及验收流程。Web 概览展示验收进度、成员状态和需要处理的问题，支持长消息排版与原文查看。

| 使用场景 | 安装入口 |
| --- | --- |
| Windows Codex App | 解压 Release 的 Desktop ZIP，安装一个本地插件并审阅 Hooks |
| Pi | 解压 Release 的 Pi TGZ，将解压出的 `package` 目录安装到 Pi |
| 只更新 4176 页面 | 在可信新版源码目录执行 `npm run web:update`，刷新页面。无需重新安装插件或重启 Hub |

## 前置条件与入口

- Node.js 24 或更新版本，支持 `node:sqlite`。Codex App 自动投递面向 Windows。
- 所有通信成员使用同一个通信项目绝对路径；各 Pi session 的代码工作目录可以不同。通信目录应位于本机磁盘，不要将运行数据库放在网络盘、同步盘或两个项目间复制。
- Pi 1.10.0，项目已信任。会话名称可留空，登记身份使用 Pi 的稳定 session ID。
- 本地协作按同一操作系统用户信任模型运行。端点 owner 和消息 lease token 只隔离过期消费者，不构成操作系统权限或认证边界。
- 消息不得携带密钥、Cookie、凭据或真实 `.env` 值。通道不需要这些信息。

在 Agent Channel 源码目录运行：

```powershell
node cli.mjs help
node cli.mjs status --project-root 'D:\path\to\your-project'
npm test
```

除 `web` 和 `supervise` 外，CLI 命令均单次退出。成功返回 `{"ok":true,"result":...}`；失败返回非零退出码及 `{"ok":false,"error":{"code":...,"message":...}}`。`LEASE_FENCED` 另带 `error.details`，包含失效类别、状态和剩余时限；不包含 owner、session ID 或 lease token 原值。文件正文为 UTF-8。未知命令或多余参数会失败。

## Windows Codex App：单插件自动通信

在 PowerShell 7 中克隆并进入仓库，再构建、安装本地插件。

```powershell
git clone --branch v0.8.0 --depth 1 https://github.com/Moluuuu/AgentChannel.git
Set-Location AgentChannel
node build-desktop-plugin.mjs
codex plugin marketplace add (Join-Path (Get-Location).Path 'dist/desktop-marketplace')
codex plugin add agent-channel-desktop@agent-channel-local
```

上述操作只安装一个插件。插件自带通信核心、Web 和唤醒程序，不需要安装 MCP、旧 Skill 或 Supervisor。Windows、Node.js 24+ 和 PowerShell 7 是运行前提。若 App 尚未显示新安装的技能，按桌面插件流程刷新/重新打开 App；不要为每个对话分别安装。

1. 在 Codex App 使用 `$agent-channel-desktop start` 启动本机控制台。Windows 唤醒程序需要从实际桌面用户环境启动；如请求本机执行授权，请先核对它是插件内的 `desktop-entry.mjs`。默认 Web 地址是 `http://127.0.0.1:4176`。
2. 每个目标对话分别用 `$agent-channel-desktop connect leader --project "<通信根绝对路径>"` 或 `connect worker --project "<通信根绝对路径>"`。它们仍使用各自的工作目录。默认项目为 Done；在 Web 选 Active 才允许自动投递和按需打开对话。
3. Leader 用同一技能在已接入项目派发任务。已加载的 App 会话直接排队；确认未加载且有待处理消息时，插件才打开原会话。Done 停止新的主动唤醒，不取消已提交的 Codex 通知、不打断轮次、不清空队列。

深链接可能切换 App 对话；Windows 加载状态探测不确定时不猜测、不打开。每条消息、每次领取代际的通知与深链接有独立持久去重记录；进程崩溃或提交结果不确定时不盲目补发。长任务须续租。已受信的 Hooks 支持在工具边界和 Stop 事件协作停止。正在运行的外部程序需自行结束。

### 投递恢复

- Active 项目的 Relay 会回收已失效的 Desktop 租约。每次只选取各收件箱的首条可领取消息，不同项目轮流调度。Done 停止新的后台唤醒与结算。
- 仅在确认 Codex 命令未启动时自动退避重试，最多三次。宿主状态未知时等待重新检测。命令结果不明或两分钟仍未领取时，在项目概览的「需要关注」中核对目标对话。若确认需要，点击「重新通知」。通知可能重复出现，原消息、尝试次数和已保存的回执历史保留。
- 自动通知中的 `--attempt N` 从 1 开始，领取、续租、回复及确认均沿用同一数字。重复通知领取不到消息时应直接结束。领取结果包含 `senderMemberId`、`taskId`、`leaseUntil` 和 `handlingDeadline`。长任务仍需在到期前续租。相同结果可重复提交，改写已提交结果会被拒绝。
- 升级时先等旧轮次完成，保留项目目录与本地控制台数据。旧通知没有轮次参数，已重投的消息必须以当前领取结果为准，不能将旧执行结果提交给新轮次。

### Hub 与会话状态

启动一次后，Hub 在本机独立运行。Web 和投递进程能分别恢复。`start` 还会守护 Hub 主进程，短时间内连续异常退出最多自动恢复三次。用 `$agent-channel-desktop health` 或 `GET /api/health` 查看版本、端口、进程、最近心跳和重启次数。若旧版本仍占用端口，新实例不会启动投递。升级时先核对实例和待处理任务，待任务结束后用旧版入口停止服务，再从新插件启动。

使用 `login plan` 预览登录启动，`login status` 查看本机设置。经确认后用 `login enable` 或 `login disable` 管理当前用户的快捷方式。默认关闭。

Pi 确认连接或恢复成功后会登记通信目录。Windows 默认使用 `%LOCALAPPDATA%\AgentChannel`，其他平台默认使用 `~/.local/share/AgentChannel`。可通过各进程共用的 `AGENT_CHANNEL_DESKTOP_DATA` 指定独立 Hub 的绝对路径。CLI 的 `--hub` 只覆盖单次命令。队列仍保留在各自的通信根。已有自定义观察台可继续显式选择原 Hub。

### Codex Hooks

默认构建包含 Hooks。仅需基础投递时可用 `node build-desktop-plugin.mjs --without-hooks` 生成 `dist/desktop-basic-marketplace`。两种构建只安装一个。

首次安装带 Hooks 的版本后，在 Codex App 的 Settings → Hooks 审阅插件。Codex 保存对当前 Hook 的信任，正常收发、切换对话和重启 Hub 无需逐次确认。新增 Hook、修改定义或更新插件内的脚本后，Codex 可能要求重新审阅。看到 `modified` 或 `untrusted` 时，对应 Hook 会被跳过，直到你审阅并信任。详见 [Codex Hooks 文档](https://developers.openai.com/codex/hooks/)。

用 `$agent-channel-desktop hooks` 分别核对当前工作区的 `enabled`、`trustStatus` 和 Hub 最近一次收到事件的时间 `lastObserved`。会话资料和 `status` 显示对应会话的活动和模型。只记录唯一绑定且 Active 的主会话，跳过子 Agent，丢弃提示词和工具内容。事件超过 90 秒后忙闲状态变为未知。

收到可信事件并匹配领取轮次时，Relay 可在租约过半后自动续租。Stop 发现本轮漏交结果时最多提醒一次。未信任、无事件、长时间没有新活动或切换 Done 时，请在原轮次到期前显式续租。升级后请按[验收清单](docs/acceptance.md)复核宿主行为。

### Worker 管理

在 4176 控制台打开项目，选中 Pi 或 Codex Worker，再打开「会话资料」。

- **归档**需要 Worker 已离线，且没有待领取或未确认的收件和未完成的外发请求。归档后该成员移入「已归档」，停止派发、公告投递和自动唤醒，保留身份、历史和回执。
- **恢复**让成员回到项目列表。用原会话重新接入后可继续自动收件，原成员 ID 保持不变。
- **删除**须二次确认，仅可移除离线且无通信历史的误登记成员。Pi 与 Codex 的原始会话仍然可用。

Worker 管理从 v5 开始提供。新版写入要求 v6，先按[升级步骤](docs/operations.md)处理 v5 项目，保留待处理项和回执。

### Leader 恢复 Worker 连接

Pi Leader 可调用 `agent_channel_worker_connection`。Codex App Leader 可通过 Agent Channel Desktop 技能调用下表中的插件命令。目标使用本项目的 Worker 成员 ID。

| 操作 | Pi 工具的 `action` | Codex Desktop 命令 |
| --- | --- | --- |
| 查看心跳、连接标识、本机进程状态和有效租约数 | `diagnose` | `worker-diagnose <project-id> <member-id>` |
| 确认原 Pi 进程已退出并且没有有效租约时释放 | `release` | `worker-release <project-id> <member-id> <connection-id> <reason>` |
| 请求仍在运行的 Pi Worker 在当前轮次结束后断开 | `request-disconnect` | `worker-request-disconnect <project-id> <member-id> <connection-id> <reason>` |

写操作使用刚诊断得到的 `connectionId`，并填写 `reason`。`WORKER_CONNECTION_CHANGED` 表示目标已断开或重连，需要重新诊断。`request-disconnect` 返回的是请求已登记。Pi 会在空闲后断开并写入 `worker_disconnected_gracefully`，现有任务可完成回复和确认，后面的消息留在队列中。断开只影响通信连接，Pi 进程和用户会话仍可继续使用。恢复原 Pi 会话时仍可使用已保存的绑定。

目标运行新版 Pi 扩展时才提供进程凭据和协作断开能力。其他 Worker 仍可查看其心跳和租约，进程状态可能为 `unknown`。CLI 提供对应的 `worker-*` 子命令，指定 `--project-root`、Leader 的 `--owner`、Worker 的 `--session`，以及写操作需要的 `--connection` 和 `--reason`。

## 首次连接 Pi

Agent Channel 按 Pi package 分发。在已克隆的 Agent Channel 仓库中运行以下命令。

```powershell
pi install (Get-Location).Path
```

安装会让 Pi 在用户级配置中登记该扩展包。每个新 session 或 fork 出来的 session 都需要先显式接入。

1. 在 Pi session 中执行 `/reload` 载入扩展。使用 Sakura Cyberdeck 的 Zentui 编辑器时，`AC` 在模型与思考强度所在行的最右侧。其他编辑器在输入区下方显示 `AC`。[状态字样与实现说明](docs/pi-zentui-status.md)
2. 为协作成员选定同一个已存在的本机目录，例如 `C:\Projects\channels\demo`。数据库保存在该目录的 `.agent-channel/channel.sqlite`。
3. Leader 执行 `/channel connect leader --project "C:\Projects\channels\demo"`，每个 Worker 执行 `/channel connect worker --project "C:\Projects\channels\demo"`。在确认框核对通信目录和会话工作目录。成员可以在不同工作目录中运行。省略 `--project` 时使用当前工作目录。
4. 用 `/channel status` 核对 `state`、`sessionId`、`projectRoot`、`projectRootSource`、`workspaceCwd` 和 `lastError`。`projectRoot` 是共享队列位置，`workspaceCwd` 是当前代码工作区；显式参数连接时来源为 `explicit`，默认连接时为 `cwd`。
5. 首次成功接入时，Pi 在本地会话文件旁保存项目和角色。正常退出、`/reload` 或切走会先释放端点。下次打开同一个会话并位于原工作目录时自动接回。`/channel disconnect` 同时停止当前连接和之后的自动接回，成员和待处理消息均保留。使用 `--no-session` 的临时会话没有持久绑定。

从旧版升级时，先完整退出 Pi 进程并打开原会话，从而加载新版模块。以前接入过、尚无保存绑定的会话，需要用原项目路径成功接入一次。

连接后 `AC` 状态指示会高亮。空闲时显示通信目录名，处理时显示消息 ID 前 8 位，重投显示 `AC · wait`，异常队列显示红色 `AC · err`。可使用 `/channel status` 查看完整状态。新加入的消息至多等待约 2 秒的检查周期，并等待 Pi 当前任务结束后交付。Pi 已空闲但未提交回复或确认时，下次检查将记录 `PI_RUN_UNCONFIRMED`，按队列退避策略重投，达到次数上限时进入异常队列。可能已执行的操作不会被撤销，重投时应按消息 ID 避免重复副作用。

Pi 获得以下工具：

| 工具 | 用途 |
| --- | --- |
| `agent_channel_reply` | 以请求 ID 返回 `completed`、`blocked` 或 `failed`，事务内保存回复并确认原请求 |
| `agent_channel_broadcast` | 向项目内其他已登记 session 发布公告，并逐端记录已读与确认 |
| `agent_channel_read` | 显式记录已读，不完成任务或释放租约 |
| `agent_channel_ack` | 完成 `notice` 或 `reply` 的消费；不代表已读或业务结果 |
| `agent_channel_members` | 查询同一项目的成员及其成员 ID |
| `agent_channel_send` | 用 `toMemberId` 精确发送 `request` 或 `notice`；省略目标时发给项目唯一 leader |
| `agent_channel_worker_connection` | 当前 Leader 诊断、释放旧端点或请求 Pi Worker 正常断开 |

消息以自定义 Agent 消息进入上下文，带来源和角色边界，不模拟人类输入，不执行 slash command。执行协作请求时仍须遵守当前项目规则和用户授权。Pi 工具与凭据的权限由运行环境管理。

### 验收本机 Pi 运行时

仓库提供真实 Pi RPC 进程的隔离往返验收。它创建临时项目、临时 Pi 配置和本机 loopback 模型服务，不读取用户的 Pi 配置、不调用外部模型，也不连接任何现有项目。本机需已安装 Pi 1.5.0；将示例值换成该版本 `dist/bundle/cli.js` 的实际路径：

```powershell
$env:AGENT_CHANNEL_TEST_PI_CLI = 'C:\path\to\pi-coding-agent\dist\bundle\cli.js'
npm run test:pi-runtime
```

测试会启动两个独立 Pi 进程，分别位于不同工作目录，并显式连接同一个独立通信目录；随后验证 leader 派发、worker 空闲时自动收件、已读标记、关联回复、leader 收件确认及断开。测试完成后会关闭进程并删除自己的临时目录。它覆盖真实扩展加载、Pi RPC、显式路径解析、工具调用和本地消息队列，但不等同于完整终端 UI 的人工验收。

Pi 到托管 Codex worker 的跨 harness 往返也可单独验收。除 Pi CLI 路径外，还需指定本机 `codex.exe`：

```powershell
$env:AGENT_CHANNEL_TEST_CODEX_BIN = 'C:\path\to\codex.exe'
npm run test:pi-codex-runtime
```

该测试在隔离项目中创建一个托管 Codex thread，由真实 Pi RPC leader 派发任务，核对 Codex Supervisor 的自动领取、关联回复，以及 Pi leader 的自动收件和确认。两个模型 endpoint 都是本机 loopback fixture，不读取用户配置、不访问外部服务。

Codex 担任项目 leader 时，可单独验收一个 Codex leader、一个 Codex worker 和两个 Pi worker 的队列拓扑：

```powershell
npm run test:codex-leader-runtime
```

测试创建两个受托管 Codex thread 和两个真实 Pi RPC session，核对 Pi workers→Codex leader 汇报、leader member→Codex worker 派发，以及各自的已读、关联回复和 ACK。它不验证人工操作 Codex Desktop leader 的 Skill/CLI 交互；该路径是显式、有人值守的收件，不提供空闲唤醒。

## Codex 收发

显式 Skill 的源码在 [`skills/agent-channel`](skills/agent-channel/SKILL.md)。将该 Skill 安装到 Codex 的 skills 目录后，可在调用时明确提供本仓库 `cli.mjs` 的绝对路径，无需修改 PATH 或安装 npm 依赖。已配置 `agent-channel` 命令的环境也可以直接使用它。每次 CLI 调用都必须传入明确的 `--project-root`。

### 安装用户级 Skill

这会将整个 Skill 文件夹复制到个人 Skill 目录 `$HOME/.agents/skills`；不会安装 CLI、修改 PATH 或把 Agent Channel 绑定到某个项目。该目录遵循 [Codex 当前的个人 Skill 搜索位置](https://developers.openai.com/codex/skills/)。若旧安装位于 `$HOME/.codex/skills/agent-channel`，更新/迁移已有副本时保持只留一份，避免同名 Skill 在选择器中重复出现。PowerShell 7：

```powershell
$repoRoot = 'D:\path\to\agent-channel'
$destination = Join-Path $HOME '.agents\skills\agent-channel'
New-Item -ItemType Directory -Path $destination -Force | Out-Null
Copy-Item -Path (Join-Path $repoRoot 'skills\agent-channel\*') -Destination $destination -Recurse -Force
```

Git Bash：

```bash
repo_root="$(cygpath -u /d/path/to/agent-channel)"
destination="$HOME/.agents/skills/agent-channel"
mkdir -p "$destination"
cp -R "$repo_root/skills/agent-channel/." "$destination/"
```

将示例路径换成 checkout 的实际位置。升级时重跑对应复制命令；之后新开 Codex session，再按下面的显式 `connect` 流程接入。

在**要接入的 Codex 会话**里选中 `$agent-channel`，输入 `connect 项目=<项目绝对路径> 角色=worker 显示名=<当前会话显示名> 模型=<当前模型标识>`。只有要担当唯一 leader 的那个会话才用 `角色=leader`。接入后可用 `$agent-channel status 项目=<同一绝对路径>` 或 `$agent-channel receive 项目=<同一绝对路径>`。Codex 的调用前缀是 `$agent-channel`；`/channel` 是 Pi 扩展命令。Skill 不会自动触发，不接管其他 Codex 会话。运行时提供 `CODEX_THREAD_ID` 时，Skill 用它与已有成员对齐；不把聊天标题当作身份。

`$agent-channel receive` 先恢复当前 owner 尚未完成的领取；没有时最多等待 30 秒。收到消息后会标记已读并按类型处理：request 完成后关联 reply，reply/notice 消费后 ack；超时则报告当前无消息。它只在当前桌面会话的活动轮次运行，不能唤醒空闲会话或在轮次结束后后台收件。需要收件时，在该 Codex 会话的活动轮次显式调用 `$agent-channel receive 项目=<项目绝对路径>`；Pi 会话仍使用 `/channel`。

也可以直接使用 CLI。每个会话用自己的稳定 session ID 和 owner。普通通信命令可以从任意工作目录运行，同一份 CLI 可用 `--project-root` 分别指向不同项目：

```powershell
$cli = 'D:\path\to\agent-channel\cli.mjs'
$projectRoot = 'D:\path\to\project'
$connection = node $cli connect --project-root $projectRoot --provider codex --role leader --session '替换为当前会话唯一ID' --name '项目 Leader' --model 'provider/model-id' | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw '通信连接失败' }
$channelOwner = $connection.result.owner

node $cli send --project-root $projectRoot --owner $channelOwner --to-session '<目标 worker 的 memberId>' --kind request --key 'review-task-001-v1' --subject '请求只读审查' --body '请审查本次改动，返回问题、证据、严重程度与建议。不得修改文件或工作流。'
# 新轮次先恢复仍有效的领取；若无结果，再用 receive。
node $cli recover --project-root $projectRoot --owner $channelOwner
node $cli receive --project-root $projectRoot --owner $channelOwner
```

多个 worker 时，`--to-role worker` 会因目标不唯一而拒绝；先运行 `members`，再用 `--to-session <memberId>` 精确派发。其他固定 session 可用 `register --provider <来源> --role worker --session <稳定ID> --name <显示名>` 离线登记，连接时使用同一身份。角色变更通过 `set-role` 显式完成；将新成员设为 leader 会在同一事务中把原 leader 降为 worker。误登记且离线、没有任何消息收发历史的非 leader 可用 `unregister --session <memberId>` 注销，系统会保留注销审计事件；leader 必须先交接。项目允许暂时没有 leader，Pi 主动发送会返回 `RECIPIENT_NOT_FOUND`，不会猜测目标。

`receive` 返回 `null` 表示没有可领取消息。领取后保存返回的 `id` 和 `lease_token`：

```powershell
# 实际读到消息后记录已读；这一步与后续 ack/reply 分开。
node $cli read --project-root $projectRoot --owner $channelOwner --id '<消息ID>' --lease '<lease_token>'

# 接收的是 reply/notice 时，消费完成后确认。
node $cli ack --project-root $projectRoot --owner $channelOwner --id '<消息ID>' --lease '<lease_token>'

# 接收的是 request 时，实际完成后返回结果；若已读，同样先调用 read。
node $cli reply --project-root $projectRoot --owner $channelOwner --id '<消息ID>' --lease '<lease_token>' --outcome completed --body '实际结果、证据和限制'

# 长任务每 120 秒租约到期前续租；建议在正常工具执行间隙每 30 秒内续租。
node $cli renew --project-root $projectRoot --owner $channelOwner --id '<消息ID>' --lease '<lease_token>'
node $cli disconnect --project-root $projectRoot --owner $channelOwner
```

会话没有当前任务时可以 `heartbeat --owner ...` 更新在线状态。CLI 操作自动更新自身心跳；超过 45 秒没有操作会显示离线，但持久消息仍可投递。owner 未被新会话替换或释放时可以恢复操作，不要每轮重连；新连接替换过期端点后，旧 owner 永久失效。存活端点不能被强制抢占。

Agent Channel 的收件箱在项目本地 SQLite 中，通过本节的 CLI 访问。所有通信 CLI 命令都必须显式传 `--project-root`，并先执行 `status` 确认 `result.root`，再用 `inbox --session <memberId>` 查看目标收件箱。

使用显式 Skill 或 CLI 时，接收方在自己的活动轮次执行 `receive` 或 `wait`。已由 Windows Desktop 插件接入且项目为 Active 的会话可由插件自动投递。`register` 建立收件地址，`send` 把消息持久化。若消息为 `pending` 且 `attempts=0`，先检查接收方的连接和交付方式，并保留原幂等键。

## 旧版独立托管路径（不适用于 Codex App）

Supervisor 在本机从 SQLite 驱动**显式托管的固定 Codex 会话**。Web 可随时关闭。每个项目一个控制者，每个会话同一时间最多一个 turn。普通消息按入队顺序处理；只有项目 leader 明确对受托管 worker 的当前 `turn_id` 执行 `correct`，才会请求宿主中断该 turn。已有桌面会话和 Pi 不会因此被接管；Pi 保留原接入和收件方式。

### 在隔离项目试用

1. 先用测试项目。将它的 `.agent-channel/` 加入 Git 忽略；Supervisor 使用该项目的 `.agent-channel/codex-home`。在项目根目录、以这个 `CODEX_HOME` 启动受支持的 Codex CLI，按需正常登录或配置模型，完成一次初始对话以持久化 session。不要复制现有桌面会话、共用其 home，或在同一个受托管 session 上并行使用其他宿主。只有空壳 thread 时，App Server 可能找不到可恢复的记录。
2. 退出该会话的原 Codex CLI。使用真实 session ID 登记该成员，再显式启用托管。下列 `$projectRoot`、`$cli` 是项目和完整工具入口的绝对路径，`$memberId` 来自 `register` 或 `members`。

   ```powershell
   node $cli manage-codex --project-root $projectRoot --session $memberId --mode enable
   $codexBin = Get-Command codex.exe -CommandType Application | Select-Object -First 1 -ExpandProperty Source
   node $cli supervise --project-root $projectRoot --codex-bin $codexBin
   ```

3. 可在另一个终端查看 `managed-status --project-root $projectRoot`。由已连接的 leader 正常 `send`，无需让受托管的 worker 另开人工轮次执行 `receive`。托管 leader 也可消费 Pi/worker 的汇报。运行需保持 Supervisor 进程存活，目前不安装系统服务；Supervisor 会在 App Server 断线后等待并重连，不会因为一次宿主退出就停止队列消费。托管 turn 使用 workspace-write、不开放工具联网、不接受交互审批；需要人工批准的工作应交还用户。

### 如何纠偏

当前项目的 leader 先用 `managed-status` 核对 `active` 中 worker 的 `turn_id`，再明确使用 `correct`。它不适用于 Pi worker 或未经托管的 Codex worker。

```powershell
node $cli correct --project-root $projectRoot --owner $channelOwner --to-session $workerMemberId --turn $turnId --key 'correct-001' --subject '调整实现方向' --body '先确认原任务已经留下的改动；保留有效部分，然后按新方向处理。'
```

纠偏任务与原任务归入同一任务链。命令成功仅代表纠偏已入库；观察台分别显示中断请求、宿主接受、原 turn 终态和纠偏启动。中断 RPC 未获接受回执时，Supervisor 每 5 秒对同一个 thread/turn 重试；收到接受回执后停止重试，但仍等待宿主确认旧 turn 已进入终态。原 turn 自然结束也会放行纠偏；未确认停止时不会启动纠偏，中断也不会撤销旧 turn 的改动。待领取消息仍受队列 TTL 约束（默认 24 小时）。

### 故障与停止

- `Ctrl+C` 停止 Supervisor 与其 App Server，保留队列和运行记录。App Server 异常断线时，Supervisor 先等待 `close` 事件确认旧进程已经退出，再按退避重连；重连期间不领取新任务，已有 `codex_runs` 保持闸门。重连后只用同一个 thread 的持久化证据核实已启动的 turn；不会自动重跑未知结果。宿主结束且任务输出有效后，Supervisor 将关联结果写回 SQLite；没有可核实的结果则回报阻塞或失败。
- 写入失败、无效 JSON 和宿主 EOF 会拒绝并清理该连接所有待回执 RPC；单个 RPC 超时只结束本次等待，不把超时视为宿主拒绝或任务未执行。关闭若在 5 秒内没有收到子进程 `close`，则保留项目控制锁，拒绝第二个 Supervisor 重叠接管。确认旧进程退出后才可用 `managed-release` 处理遗留控制权。
- 本地 App Server 可能在上一轮模型请求失败后保留 `systemError`。Supervisor 先回写这次失败，之后允许在同一会话执行下一条排队任务。仍有活动 turn 或启动结果未知时，继续等待该运行记录核实。
- 遇到遗留控制权，先核实 **Supervisor 与其 App Server 均已退出**，查 `managed-status` 的 controller，再用 `managed-release --project-root $projectRoot --controller <ID>`。旧 PID 仍存在时拒绝释放。`managed-abandon --project-root $projectRoot --id <消息ID>` 只适用于无法绑定 turn 的未知启动；核实宿主已退出后由管理员决定。原请求会留下阻塞结果，不重跑，也不伪造停止回执。已绑定但无法核实终态的 turn 保留等待，不自动放行纠偏。
- 切回手动消费：待活动 turn 和优先纠偏处理完毕，再运行 `manage-codex --project-root $projectRoot --session $memberId --mode disable`。启用托管期间手动 `receive` 被拒绝，但同一成员可连接 CLI 发送和发布消息。
- v5 升级前停止所有旧消费者，先在隔离项目验证备份和回滚。

原生宿主的回归测试使用临时 Codex home 和回环 HTTP 模型替身。将 `AGENT_CHANNEL_TEST_CODEX_BIN` 设为 `codex.exe` 绝对路径后运行 `node --test test/codex-host.test.mjs`，可验证原生 App Server 的同一 thread 恢复与纠偏，以及和 Pi adapter fixture 的双向请求、回复与确认。Pi API fixture 测试不替代真实 Pi session 验收。未指定二进制时跳过原生用例。

## 本机只读观察台

观察台默认与桌面插件共用项目列表。它只显示显式注册的项目，工具所在目录不会自动成为项目。`project-add` 为没有数据库的项目初始化队列，已有 v3 至 v6 只读核验。注册表保存在 Hub 的 `.agent-channel/dashboard-projects.json`，移除项目只移除注册，通信数据仍保留。

```powershell
# 在目标项目根目录执行一次，注册并按需初始化队列
$hubCli = 'D:\path\to\agent-channel\cli.mjs'
node $hubCli project-add --root (Get-Location).Path --name '项目显示名'

# 仅绑定 127.0.0.1，Ctrl+C 停止
node $hubCli web --port 4173

# 可选：移除项目注册，不触碰数据库或源代码
node $hubCli project-remove --id '<项目ID>'
```

观察台每 3 秒读取项目队列、固定成员状态、任务链、公告逐成员回执和近期审计；仅开放 GET，SQLite 使用只读连接。默认项目概览先给出在线/运行/关注摘要，再展示离线收件、投递异常及近期任务。成员通讯录优先列 leader，并同时标出来源、角色、在线及待处理数；手机端频道导航与成员列表分区，可横向切换成员。打开消息使用详情侧栏，正文与投递状态优先呈现，技术 ID 和模型信息收纳在折叠区；项目公告详情同时显示每位成员的已读和消费确认时间。会话和任务记录基于最近通道消息，加上待处理与纠偏记录；项目群聊展示最近 50 条公告。数据库或项目目录不可用时保留项目项并单独显示不可用，不影响其他已注册项目。页面不提供写消息、领取、确认或任务派发操作。它展示的是 Agent Channel 记录，不包含 Codex/Pi 宿主原生对话。公告在发布时按当时已登记成员快照投递，也包括离线成员；后续新登记的成员不会追收旧公告。各项目数据库与队列相互隔离；同一套工具可按项目根目录访问对应队列，跨项目通信尚未实现。

观察台对同一台机器上的本地用户开放，不提供身份认证。消息正文会显示给能够访问本地页面或项目 SQLite 文件的用户，不要传递密钥、Cookie、凭据或真实 `.env` 值；需要多用户或远程访问时，必须先设计认证和授权，不得直接改为 `0.0.0.0` 监听。

## 故障恢复与公告 CLI

`wait` 是有限超时的轮询领取；`recover` 只恢复当前仍有效 owner 原先领取的消息，不创建新租约，也不允许其他消费者抢占。恢复后继续用同一租约确认/回复，避免“领取成功但进程没保存返回值”造成消息被锁到租约超时。

```powershell
$cli = 'D:\path\to\agent-channel\cli.mjs'
$projectRoot = 'D:\path\to\project'
node $cli recover --project-root $projectRoot --owner $channelOwner
node $cli wait --project-root $projectRoot --owner $channelOwner --timeout-ms 30000
node $cli post --project-root $projectRoot --owner $channelOwner --key 'status-2026-11-19-v1' --subject '阶段状态' --body '已完成协议验收，待处理项：...'
node $cli set-model --project-root $projectRoot --owner $channelOwner --model 'provider/model-id'
```

`post` 使用稳定幂等键将公告投递给发布时已登记的其他所有 session，并在观察台按成员分别显示已读和消费确认。Pi 上报 `ctx.model`，托管 Codex 使用 App Server 恢复会话时返回的模型；手动接入的其他成员可用 `connect --model` 或 `set-model` 提供。

## 消息契约与可靠性

`request` 必须通过关联回复完成，不能单独 ack。`request` 表示需处理的协作请求，`reply` 是关联该请求的唯一终态结果，`notice` 表示无需回复的通知。单条正文最多 64 KiB，总待处理消息最多 1000 条。请求的完成以实际 `reply.outcome` 及其证据为准，队列 `acked` 仅是消费确认。

```text
pending → inflight → acked
             ↓
      pending（退避重试）→ inflight … → dead

request ──reply_to── reply（completed / blocked / failed）
```

- SQLite WAL、FULL 同步、事务和唯一约束实现持久化、原子领取、发送去重及回复与确认的一致性。5 秒数据库忙等待后仍冲突会返回错误，调用者使用相同幂等键重试。
- 普通消息的幂等键不能以 `reply:` 开头，该前缀保留给关联回复。幂等键在同一发送端内唯一。重试必须保持键和内容相同；内容变化需要新键。同一键内容不同返回 `IDEMPOTENCY_CONFLICT`，不会悄悄覆盖。
- 幂等指纹包含收件 session、正文、任务 ID、父消息、关联回复、结果及公告关联。相同键但任务链不同会返回 `IDEMPOTENCY_CONFLICT`。request 的默认 task ID 由发送 session 与幂等键稳定生成；子任务显式指向 parent 后继承 task ID。
- 手动路径通过 `read` 写入 `read_at`；托管路径在宿主完成该消息的 turn 后记录已读。`acked_at` 只表示消费确认；手动 ack 不推断已读。离线登记成员也有独立队列项，重连后可领取。
- 旧版本若已用 `reply:` 普通键占用内部键，或留下已确认但无回复的请求，不会自动迁移；核实后使用新幂等键重新发起任务，保留历史记录。
- 每端同时仅有一条处理中消息。领取生成新租约 token；过期 token、过期 owner 都不能续租、确认或提交结果。
- 租约 120 秒，Pi 处理期间每 2 秒检查并续租；每次领取总处理时间最多 30 分钟。崩溃、退出或重载后可重投；最多 5 次尝试，退避为 1、2、4、8 秒，达到上限进入 `dead`。消息整体 24 小时过期。
- Pi 续租发现已过期时，保留已确认的会话连接，等当前轮次空闲后按队列策略重新领取。旧租约失效后禁止凭它提交结果。
- 超时状态在下一次 `receive` 或 Supervisor 调度时结算；查看状态不会改变队列。活动托管 turn 不因消息过期而自动重跑。
- 语义是至少一次交付。注入 Pi 和数据库不是同一事务，崩溃窗口可能重复交付。需要副作用的业务操作仍必须自带幂等机制。
- Pi 正常关闭与 `/reload` 释放端点和租约。异常退出时，恢复方只有在确认持有对应端点的旧本机进程已退出后才立即接回。无法确认时等待心跳过期，`/channel status` 显示 `reconnecting`。
- `reply` 不允许再次 `reply`，扩展收到 `reply/notice` 只确认，避免自动回声。主动新请求应有明确任务边界和新幂等键，不自动互相续派任务。

## 检查与故障处理

```powershell
node cli.mjs status --project-root $projectRoot
node cli.mjs inbox --project-root $projectRoot --agent codex --limit 20
node cli.mjs get --project-root $projectRoot --id '<消息ID>'
node cli.mjs events --project-root $projectRoot --limit 50
```

| 错误/现象 | 处理 |
| --- | --- |
| `ENDPOINT_BUSY` / `reconnecting` | Pi 正在等待旧连接释放，期间会自动重试。若另一个终端仍打开同一 session，在那个终端执行 `/channel disconnect` 或正常退出。当前终端的 `/channel disconnect` 可取消等待 |
| `OWNER_FENCED` | 停止使用旧 owner，确认当前任务归属后重新连接 |
| `LEASE_FENCED` | 原结果不得直接确认；先检查结构化 `error.details.failureReasons` 和消息状态，核实是否已重投或由新 owner 接管，再决定后续操作；不要盲目重发 |
| `disconnected`、`lastError: null` | 还未显式接入。在目标 Pi 会话执行 `/channel connect worker` 并核对显示的项目路径 |
| `UNTRUSTED_PROJECT` / `PROJECT_MISMATCH` | 用 `/channel status` 查看 `lastError` 和 `workspace`，确认项目受信任且当前目录正确后重新连接 |
| `/channel` 未出现或仍显示旧版 `status: null` | 确认项目只有新版入口；`/reload` 后仍无变化时，退出 Pi 进程、恢复原会话，再运行 `/channel connect` |
| `QUEUE_FULL` | 排查离线/卡住消费者；已完成/已失败记录不计入容量 |
| `dead` | 查看 `last_error`、审计及历史结果，修复后经人工判断用新幂等键重新发送 |
| Pi 注入失败 | 记录 `PI_INJECTION_FAILED` 并按上限重试，不报告送达成功 |
| 磁盘满、SQLite 损坏、schema 不匹配 | 非零失败；保留数据库供排查，不自动删除、重建或吞掉异常 |

数据库包含消息正文，属于本地协作数据。审计事件只含标识、时间、次数和原因。不会自动删除历史；需要清理或搬迁时由维护者协调停用两端并备份数据库及 WAL/SHM，不能只复制一个正在写入的 SQLite 文件。

升级通道代码或 `config.json` 后，两端使用同一版本。如果 `/reload` 后 Pi 仍使用旧模块，正常退出 Pi 并恢复原会话。测试使用会自动清理的隔离数据库。

## 测试边界

`npm test` 覆盖真实 SQLite、Codex CLI 跨进程收发与项目隔离、并发 schema 迁移、8 进程竞争、异常进程退出、事务回滚、幂等任务链、多 worker 收件箱隔离、leader 交接、离线公告回执、续租、Pi adapter fixture，以及可选的 Pi RPC 和 Pi→Codex managed runtime 往返。两个运行时测试使用 loopback 模型和临时项目，不替代真实模型/provider 或交互式 Pi TUI 验收。项目试用见[四向验收](docs/acceptance.md)，当前进度见 [`docs/STATUS.md`](docs/STATUS.md)，架构决策见 [`docs/architecture.md`](docs/architecture.md)。
