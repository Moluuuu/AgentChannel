# 第一次通信

目标是让两个不同的会话交换一条 `HELLO-AC`，并确认双方都读到了消息。请先[安装你要使用的工具](installation.md)。这次练习不需要代码仓库或已有项目。

## 1. 创建一个空目录

在本机选一个新目录。两个会话可以在不同的工作区运行，但必须填写同一个通信目录。

- Windows PowerShell 运行 `New-Item -ItemType Directory -Path "$HOME/Channels/demo" | Select-Object -ExpandProperty FullName`。
- macOS 或 Linux 运行 `mkdir -p "$HOME/Channels/demo" && cd "$HOME/Channels/demo" && pwd -P`。

复制输出的**完整绝对路径**，在下文中替换 `D:/Channels/demo`。聊天框不会替你展开 `$HOME`。

## 2. 选一个主会话和一个执行会话

打开两个不同会话，各执行下表里对应的**一条**命令。每个项目只有一名 Leader。两个角色可以使用相同工具。

| 在哪里输入 | 主会话 Leader | 执行会话 Worker |
| --- | --- | --- |
| Pi 对话 | `/channel connect leader --project "D:/Channels/demo"` | `/channel connect worker --project "D:/Channels/demo"` |
| Codex App 对话 | `$agent-channel-desktop connect leader --project "D:/Channels/demo"` | `$agent-channel-desktop connect worker --project "D:/Channels/demo"` |

- **用 Pi** 时核对弹窗里的通信目录和工作区，确认后执行 `/channel status`。检查 `connected: true`、`role`、`projectRoot`。保持 Pi 进程运行。
- **只要有一个 Codex App 会话**，先确认插件已启动。连接结果应包含 `projectId` 和 `memberId`。到[本地看板](http://127.0.0.1:4176/)选择 demo，确认两位成员和角色，再把左下角的「Codex 自动投递」从 Done 切到 **Active · 按需唤醒**。空闲且已加载的会话可直接收到通知，未加载的对话可能被打开。纯 Pi 项目跳过这一步。

## 3. 只发一次

把下面这段话发给 **Leader**，让 Worker 空闲等待。

> 请在 Agent Channel 当前项目中查找唯一的 Worker，给它发送一条协作请求，正文为「只回复 HELLO-AC，不读取或修改项目文件」。只发一次。收到关联回复后，请确认消费，并告诉我回复正文、原请求 ID 和关联回复 ID。

等待实际回复。Leader 刚说「已发送」时，Worker 可能还没领取。正常情况下无需手动收件。

## 4. 核对结果

| 看到什么 | 说明 |
| --- | --- |
| Worker 给原请求返回 `HELLO-AC` | 请求已经被处理 |
| Leader 收到 `HELLO-AC`，回复的 `reply_to` 或 `replyTo` 对应原请求 ID | 回复正确关联 |
| 请求、回复两条记录均为「已确认」或 `acked` | 双方都完成了消费确认 |

使用看板时，打开成员会话查看消息与回执。纯 Pi 可以用 `/channel status` 核对两个收件箱的 `acked` 数量，在这个全新项目中各应为 1。正式任务的「待验收」与消息回执分开，检查结果后可以请 Leader 验收这条练习任务。

如果只有「待领取」或收不到回信，保留原消息 ID，按[未收到消息](../guides/troubleshooting.md)排查，避免重复派发。接下来可以[加入更多成员](../guides/projects.md)或[分派真实任务](../guides/tasks.md)。
