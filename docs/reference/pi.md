# Pi 扩展

从源码安装时，在仓库根目录运行 `pi install (Get-Location).Path`。如果已安装发行包，请避免重复注册。

1. 在 Pi session 中执行 `/reload` 载入扩展。使用 Sakura Cyberdeck 的 Zentui 编辑器时，`AC` 在模型与思考强度所在行的最右侧。其他编辑器在输入区下方显示 `AC`。[状态字样与实现说明](pi-zentui-status.md)
2. 为协作成员选定同一个已存在的本机目录，例如 `C:\Projects\channels\demo`。数据库保存在该目录的 `.agent-channel/channel.sqlite`。
3. Leader 执行 `/channel connect leader --project "C:\Projects\channels\demo"`，每个 Worker 执行 `/channel connect worker --project "C:\Projects\channels\demo"`。在确认框核对通信目录和会话工作目录。成员可以在不同工作目录中运行。省略 `--project` 时使用当前工作目录。
4. 用 `/channel status` 核对 `state`、`sessionId`、`projectRoot`、`projectRootSource`、`workspaceCwd` 和 `lastError`。`projectRoot` 是共享队列位置，`workspaceCwd` 是当前代码工作区；显式参数连接时来源为 `explicit`，默认连接时为 `cwd`。
5. 首次成功接入时，Pi 在本地会话文件旁保存项目和角色。正常退出、`/reload` 或切走会先释放端点。下次打开同一个会话并位于原工作目录时自动接回。`/channel disconnect` 同时停止当前连接和之后的自动接回，成员和待处理消息均保留。使用 `--no-session` 的临时会话没有持久绑定。

从旧版升级时，先完整退出 Pi 进程并打开原会话，从而加载新版模块。以前接入过、尚无保存绑定的会话，需要用原项目路径成功接入一次。

连接后 `AC` 状态指示会高亮。空闲时显示通信目录名，处理时显示消息 ID 前 8 位，重投显示 `AC · wait`，异常队列显示红色 `AC · err`。可使用 `/channel status` 查看完整状态。新加入的消息至多等待约 2 秒的检查周期，并等待 Pi 当前任务结束后交付。Pi 已空闲但未提交回复或确认时，下次检查将记录 `PI_RUN_UNCONFIRMED`，按队列退避策略重投，达到次数上限时进入异常队列。可能已执行的操作不会被撤销，重投时应按消息 ID 避免重复副作用。

Pi 扩展提供以下工具。

| 工具 | 用途 |
| --- | --- |
| `agent_channel_reply` | 以请求 ID 返回 `completed`、`blocked` 或 `failed`，事务内保存回复并确认原请求 |
| `agent_channel_broadcast` | 向项目内其他已登记 session 发布公告，并逐端记录已读与确认 |
| `agent_channel_read` | 显式记录已读，不完成任务或释放租约 |
| `agent_channel_ack` | 完成 `notice` 或 `reply` 的消费；不代表已读或业务结果 |
| `agent_channel_members` | 查询同一项目的成员及其成员 ID |
| `agent_channel_send` | 用 `toMemberId` 精确发送 `request` 或 `notice`；省略目标时发给项目唯一 leader |
| `agent_channel_task` | 创建任务、报告进度、调整方向及验收，见[任务操作](tasks.md) |
| `agent_channel_worker_connection` | 当前 Leader 诊断、释放旧端点或请求 Pi Worker 正常断开 |

消息以自定义 Agent 消息进入上下文，带来源和角色边界，不模拟人类输入，不执行 slash command。执行协作请求时仍须遵守当前项目规则和用户授权。Pi 工具与凭据的权限由运行环境管理。
