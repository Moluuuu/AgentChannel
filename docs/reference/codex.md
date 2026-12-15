# Windows Codex App

从源码构建时，在仓库根目录的 PowerShell 7 中执行以下命令。已安装发行包的用户可以跳过这一步。

```powershell
node scripts/build-desktop.mjs
codex plugin marketplace add (Join-Path (Get-Location).Path 'dist/build-0.9.1/desktop-marketplace')
codex plugin add agent-channel-desktop@agent-channel-local
```

深链接可能切换 App 对话；Windows 加载状态探测不确定时不猜测、不打开。每条消息、每次领取代际的通知与深链接有独立持久去重记录；进程崩溃或提交结果不确定时不盲目补发。长任务须续租。已受信的 Hooks 支持在工具边界和 Stop 事件协作停止。正在运行的外部程序需自行结束。

## 投递恢复

- Active 项目的 Relay 会回收已失效的 Desktop 租约。每次只选取各收件箱的首条可领取消息，不同项目轮流调度。Done 停止新的后台唤醒与结算。
- 仅在确认 Codex 命令未启动时自动退避重试，最多三次。宿主状态未知时等待重新检测。命令结果不明或两分钟仍未领取时，在项目概览的「需要关注」中核对目标对话。若确认需要，点击「重新通知」。通知可能重复出现，原消息、尝试次数和已保存的回执历史保留。
- 自动通知中的 `--attempt N` 从 1 开始，领取、续租、回复及确认均沿用同一数字。重复通知领取不到消息时应直接结束。领取结果包含 `senderMemberId`、`taskId`、`leaseUntil` 和 `handlingDeadline`。长任务仍需在到期前续租。相同结果可重复提交，改写已提交结果会被拒绝。
- 升级时先等旧轮次完成，保留项目目录与本地控制台数据。旧通知没有轮次参数，已重投的消息必须以当前领取结果为准，不能将旧执行结果提交给新轮次。

## Hub 与会话状态

启动一次后，Hub 在本机独立运行。Web 和投递进程能分别恢复。`start` 还会守护 Hub 主进程，短时间内连续异常退出最多自动恢复三次。用 `$agent-channel-desktop health` 或 `GET /api/health` 查看版本、端口、进程、最近心跳和重启次数。若旧版本仍占用端口，新实例不会启动投递。升级时先核对实例和待处理任务，待任务结束后用旧版入口停止服务，再从新插件启动。

使用 `login plan` 预览登录启动，`login status` 查看本机设置。经确认后用 `login enable` 或 `login disable` 管理当前用户的快捷方式。默认关闭。

Pi 确认连接或恢复成功后会登记通信目录。Windows 默认使用 `%LOCALAPPDATA%\AgentChannel`，其他平台默认使用 `~/.local/share/AgentChannel`。可通过各进程共用的 `AGENT_CHANNEL_DESKTOP_DATA` 指定独立 Hub 的绝对路径。CLI 的 `--hub` 只覆盖单次命令。队列仍保留在各自的通信根。已有自定义观察台可继续显式选择原 Hub。

## Codex Hooks

默认构建包含 Hooks。仅需基础投递时可用 `node scripts/build-desktop.mjs --without-hooks` 生成 `dist/build-0.9.1/desktop-basic-marketplace`。两种构建只安装一个。

首次安装带 Hooks 的版本后，在 Codex App 的 Settings → Hooks 审阅插件。Codex 保存对当前 Hook 的信任，正常收发、切换对话和重启 Hub 无需逐次确认。新增 Hook、修改定义或更新插件包内的文件后，Codex 可能要求重新审阅。看到 `modified` 或 `untrusted` 时，对应 Hook 会被跳过，直到你审阅并信任。详见 [Codex Hooks 文档](https://developers.openai.com/codex/hooks/)。

用 `$agent-channel-desktop hooks` 分别核对当前工作区的 `enabled`、`trustStatus` 和 Hub 最近一次收到事件的时间 `lastObserved`。会话资料和 `status` 显示对应会话的活动和模型。只记录唯一绑定且 Active 的主会话，跳过子 Agent，丢弃提示词和工具内容。事件超过 90 秒后忙闲状态变为未知。

收到可信事件并匹配领取轮次时，Relay 可在租约过半后自动续租。Stop 发现本轮漏交结果时最多提醒一次。未信任、无事件、长时间没有新活动或切换 Done 时，请在原轮次到期前显式续租。升级后请按[验收清单](../development/testing.md)复核宿主行为。

## 安装检查与登录启动

源码目录运行 `node cli.mjs version`，Pi 用 `/channel version` 或 `/channel doctor`。Codex 用 `$agent-channel-desktop doctor --project "D:/Channels/demo"` 查看安装版、当前运行构建是否匹配、Hooks、数据库和过期租约。仅看到进程或 trusted 仍需核对真实事件、领取和回执。

登录启动默认为关。对已安装插件入口执行 `login plan` 预览，`login status` 检查。经本机用户确认后执行 `login enable` 创建该用户的 Windows 启动快捷方式，`login disable` 仅移除目标完全匹配的一项。升级插件、变更安装路径、端口或 Node 路径前用原入口先停用。启动使用登录环境里的 PowerShell 7 与 Codex 可执行文件。
