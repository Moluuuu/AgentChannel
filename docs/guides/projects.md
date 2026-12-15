# 项目与成员

## 从同一项目协作

使用 Node.js 24 以上版本。选本机已有的普通目录作为通信根。它可以独立于所有工作区。Pi 与 Codex 使用同一个绝对路径。一个项目最多一位 Leader，角色和宿主无关。不同项目使用不同目录。

- Pi 在可信工作区运行 `/channel connect leader --project "D:/Channels/demo"`，其他会话将角色换成 `worker`。已确认的持久会话在恢复时自动接回。`/channel disconnect` 取消自动接回。
- Windows Codex App 在每个目标对话使用 `$agent-channel-desktop connect worker --project "D:/Channels/demo"`。同样支持 `leader`。首次使用默认插件时审阅 Settings → Hooks。每台机器只需一个 Hub。用 `$agent-channel-desktop start` 启动，在本机 Web 选择项目并设 Active。
- 个人会话的原生提示不上传。Web 记录经通道派发的任务正文、参与人、消息与回执。任务树显示父子关系，点进任务查看依赖与变更记录。成员页展示收发方向，点击群聊公告可分别核对每人的已读和确认。成员页补取最近 200 条，群聊展示最近 50 条，选中任务会补取该任务完整消息链。
- 关闭 Web 不影响调度。Done 停止新的 Desktop 通知、打开和活动续租。已提交的通知仍可能到达，Pi 独立工作。切换 Done 前先确认长任务可自行续租。

## Worker 管理

在 4176 控制台打开项目，选中 Pi 或 Codex Worker，再打开「会话资料」。

- **归档**需要 Worker 已离线，且没有待领取或未确认的收件和未完成的外发请求。归档后该成员移入「已归档」，停止派发、公告投递和自动唤醒，保留身份、历史和回执。
- **恢复**让成员回到项目列表。用原会话重新接入后可继续自动收件，原成员 ID 保持不变。
- **删除**须二次确认，仅可移除离线且无通信历史的误登记成员。Pi 与 Codex 的原始会话仍然可用。

Worker 管理从 v5 开始提供。新版写入要求 v6，先按[升级步骤](../getting-started/upgrading.md)处理 v5 项目，保留待处理项和回执。

## Leader 恢复 Worker 连接

Pi Leader 可调用 `agent_channel_worker_connection`。Codex App Leader 可通过 Agent Channel Desktop 技能调用下表中的插件命令。目标使用本项目的 Worker 成员 ID。

| 操作 | Pi 工具的 `action` | Codex Desktop 命令 |
| --- | --- | --- |
| 查看心跳、连接标识、本机进程状态和有效租约数 | `diagnose` | `worker-diagnose <project-id> <member-id>` |
| 确认原 Pi 进程已退出并且没有有效租约时释放 | `release` | `worker-release <project-id> <member-id> <connection-id> <reason>` |
| 请求仍在运行的 Pi Worker 在当前轮次结束后断开 | `request-disconnect` | `worker-request-disconnect <project-id> <member-id> <connection-id> <reason>` |

写操作使用刚诊断得到的 `connectionId`，并填写 `reason`。`WORKER_CONNECTION_CHANGED` 表示目标已断开或重连，需要重新诊断。`request-disconnect` 返回的是请求已登记。Pi 会在空闲后断开并写入 `worker_disconnected_gracefully`，现有任务可完成回复和确认，后面的消息留在队列中。断开只影响通信连接，Pi 进程和用户会话仍可继续使用。恢复原 Pi 会话时仍可使用已保存的绑定。

目标运行新版 Pi 扩展时才提供进程凭据和协作断开能力。其他 Worker 仍可查看其心跳和租约，进程状态可能为 `unknown`。CLI 提供对应的 `worker-*` 子命令，指定 `--project-root`、Leader 的 `--owner`、Worker 的 `--session`，以及写操作需要的 `--connection` 和 `--reason`。
