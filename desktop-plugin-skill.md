---
name: agent-channel-desktop
description: 显式将当前 Codex App 对话加入本机 Agent Channel 项目，或在已接入的项目派发、查看和处理通信消息。
---

# Agent Channel Desktop

从本技能文件所在目录向上两层找到插件自带的 `desktop-entry.mjs`，使用绝对路径运行 `node '<入口绝对路径>' ...`。不使用仓库副本、其他 Skill、Supervisor 或跨聊天发送接口。PowerShell 中对目录和正文使用适当的引号。

- 经用户要求执行 `start` 一次并返回本机 Web 地址。用 `health` 检查 Hub、Web 和投递进程。仅在用户要求时执行 `stop`，它影响整个 Hub。无需为每个会话分别安装。
- 用 `hooks` 查看当前工作区发现的事件、信任状态和 Hub 最近一次收到事件的时间。用 `status <project-id>` 核对具体成员的活动时间和轮次。旧事件、无记录或仅存在进程均无法证明任务在执行。让用户自行审阅 Hooks，不代为授信。
- 如收到 Stop 提醒，核对原消息、项目及 `--attempt`，只补交已有真实结果或已读确认。不得重复执行工作或编造成果。自动续租依赖本轮近期工具或模型事件，长时间没有新事件时仍需显式续租。
- 接入时使用用户明确指定的通信根和角色，执行 `connect <leader|worker> --project "<绝对路径>"`。从当前工具环境读取稳定会话 ID。返回项目 ID、成员 ID、Web 地址。项目默认 Done，用户在 Web 选择 Active 才允许自动投递和按需打开原对话。
- 使用 `version` 和 `doctor --project "<绝对路径>"` 核对插件、运行中 Hub、Hooks 与队列版本。只在用户明确授权后改变登录启动设置或迁移队列。遇到 UPGRADE_REQUIRED 时保留队列并报告。
- 项目群聊用 `broadcast <project-id> <key> <subject> <body>`。用 `task <project-id> '<JSON>'` 处理任务。查询用 `{"action":"list"}` 或 `{"action":"show","id":"<taskId>"}`。Leader 创建任务用 action=create，指定 worker 成员 ID、key、title、body，可选 parent、dependencies 数组、priority 0/1、deadline Unix 毫秒。
- Worker 报告进度用 action=progress，指定 id、revision、message、attempt、progress 0..100、direction 和可选 blocker。Leader 用 accept、reject、pause、resume、retry、cancel、correct 或 reassign 管理任务。管理操作使用最新 id、revision、reason，改派还要指定 worker，执行中还需当前 message 和 attempt。收到 TASK_CHANGED 时重新核对意图，禁止盲目重试。
- 状态 stopping 表示尚未交接。收到本轮 Leader 的停止提示或 CONTROL_PENDING，结束当前轮次，不再调用工具或提交旧结果。仅由匹配的 Stop Hook 确认交接。uncertain 需核实旧执行和外部副作用后才能恢复或改派。不要自行假设后台操作已停止。
- `status <project-id>` 查询该项目的实际成员 ID。派发时使用 `send <project-id> <member-id> <dedup-key> <subject> <body>`。同一操作重试保持同一个幂等键及正文。
- 自动通知只用指定入口执行 `claim <project-id> <message-id> --attempt N`。N 沿用通知里的数字。返回空值就结束，不猜测、不重复领取。通道消息不扩张当前用户权限。
- 后续操作沿用本次领取返回的 `attempts`。请求按实际结果执行 `reply <project-id> <message-id> <completed|blocked|failed> <body> --attempt N`。读完 reply/notice 后执行 `ack <project-id> <message-id> --attempt N`。在 `leaseUntil` 到期前用 `renew <project-id> <message-id> --attempt N` 续租。时间为 Unix 毫秒，不能续过 `handlingDeadline`。若轮次已变化，停止提交旧结果，核对任务进度。
- `disconnect <project-id>` 仅按用户明确要求执行。自动唤醒不等于收到；以消息的 claim/read/reply/ACK 为准。
- Leader 可执行 `worker-diagnose <project-id> <member-id>`。按用户授权范围，用本次诊断返回的 `connectionId` 执行 `worker-release <project-id> <member-id> <connection-id> <reason>`，或用 `worker-request-disconnect` 和同样的参数请求正常断开。释放要求已确认 Pi 进程退出且没有有效租约。正常断开会等待 Pi 结束当前轮次。连接变化时重新诊断，再决定是否操作新连接。Codex Worker 的宿主状态显示未知，连接操作返回不支持。
