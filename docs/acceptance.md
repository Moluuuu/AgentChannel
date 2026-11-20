# 四向通信验收

先选一个不含旧 `.agent-channel/channel.sqlite` 的本机测试项目。Pi 和 Codex 选同一绝对项目目录，不要用两个 worktree 代替同一项目。一个项目只需要一个 leader；其余 session 使用 worker。验收只发约定回执，不要求改业务代码。

## 连接

1. Pi：从测试项目目录用 `pi -e <Agent Channel checkout>/.pi/extensions/agent-channel.ts` 试用，或按 README 安装本地包。显式运行 `/channel connect leader` 或 `/channel connect worker`，确认根路径。不要同时加载旧项目扩展和新版包。
2. Codex：在目标会话调用 `$agent-channel connect`，附上项目绝对路径、角色和 checkout 的 `cli.mjs` 绝对路径，确认登记的是本会话的 ID。也可按 README 直接用 CLI。
3. 测试空闲 Codex 自动收件时，按 README 单独准备一个托管 Codex session，并在同项目运行 `supervise`。普通桌面对话可测试显式收件，不能替代这一步。

## 验证唯一 leader

分别用 Pi 和 Codex 担任 leader 验收。先接入一个 leader，再用另一端的不同 session 尝试以 leader 接入，确认返回 `LEADER_EXISTS`，原 leader 保持不变。将另一端接为 worker 后，可用 `set-role --session <该成员的 memberId> --role leader` 显式交接。确认原 leader 变为 worker，新的 `--to-role leader` 请求只投到新 leader；已发给原成员的消息不会随角色转移。

## 验收矩阵

| 请求方向 | 发起方式 | 接收方式 |
| --- | --- | --- |
| Codex → Pi | Skill `send`，选择目标成员 ID | 已接入的空闲 Pi 自动开启一轮 |
| Codex → Codex | Skill `send`，选择目标成员 ID | 专用托管 Codex 自动开启一轮；普通桌面模式需明确 `receive` |
| Pi → Pi | `agent_channel_members` 查 ID；`agent_channel_send` 指定 `toMemberId` | 已接入的空闲 Pi 自动开启一轮 |
| Pi → Codex | `agent_channel_send` 指定 `toMemberId`，或默认发给唯一 leader | 专用托管 Codex 自动开启一轮；普通桌面模式需明确 `receive` |

四条请求分别使用不同幂等键和独特文本。对每条消息按 ID 核验：只有目标成员领取；请求与回复的 `reply_to` 相符；回复正文能识别原任务；双方消费记录最终可查询。重复发相同键和正文时，原消息 ID 必须保持不变。暂停收件端再派发一次，确认消息先 `pending`，恢复收件后再处理，不能把 `pending` 当送达。对真实 Codex/Pi 会话的测试应记录版本、使用模式、通过项和未通过项，不保留凭据或真实项目消息。

## 旧项目迁移

把四向验收和实际项目切换分开。切换前停旧写入端，确认未完成任务和在线端点，做一致的 SQLite 备份，再把两端统一切到本仓库。新版第一次打开可写队列可能迁移数据库；连 `status` 也不要在未授权迁移的旧项目上运行。旧运行时不能写 v4。失败时先停止新版消费者，保留新版验收记录，再按备份和旧入口回切；不要同时让旧端和新端消费同一项目。
