# 四向通信验收

先选一个不含旧 `.agent-channel/channel.sqlite` 的本机测试项目。Pi 和 Codex 选同一绝对项目目录，不要用两个 worktree 代替同一项目。一个项目只需要一个 leader；其余 session 使用 worker。验收只发约定回执，不要求改业务代码。

## 连接

1. Pi：从测试项目目录用 `pi -e <Agent Channel checkout>/.pi/extensions/agent-channel.ts` 试用，或按 README 安装本地包。显式运行 `/channel connect leader` 或 `/channel connect worker`，确认根路径。不要同时加载旧项目扩展和新版包。
2. Codex App 自动收件使用 `$agent-channel-desktop connect`。提供同一个通信目录和角色，并在测试控制台把该项目切到 Active。显式收件可用 `$agent-channel connect` 或 CLI。
3. 如果要验证专用 App Server 托管，请单独准备托管会话，并在同项目运行 `supervise`。分别记录测试使用的 Codex 交付方式。

## 验证唯一 leader

分别用 Pi 和 Codex 担任 leader 验收。先接入一个 leader，再用另一端的不同 session 尝试以 leader 接入，确认返回 `LEADER_EXISTS`，原 leader 保持不变。将另一端接为 worker 后，可用 `set-role --session <该成员的 memberId> --role leader` 显式交接。确认原 leader 变为 worker，新的 `--to-role leader` 请求只投到新 leader；已发给原成员的消息不会随角色转移。

## 验收矩阵

| 请求方向 | 发起方式 | 接收方式 |
| --- | --- | --- |
| Codex → Pi | Skill `send`，选择目标成员 ID | 已接入的空闲 Pi 自动开启一轮 |
| Codex → Codex | Skill `send`，选择目标成员 ID | Windows Desktop 插件和专用托管可自动交付，显式模式使用 `receive` |
| Pi → Pi | `agent_channel_members` 查 ID；`agent_channel_send` 指定 `toMemberId` | 已接入的空闲 Pi 自动开启一轮 |
| Pi → Codex | `agent_channel_send` 指定 `toMemberId`，或默认发给唯一 leader | Windows Desktop 插件和专用托管可自动交付，显式模式使用 `receive` |

四条请求分别使用不同幂等键和独特文本。对每条消息按 ID 核验：只有目标成员领取；请求与回复的 `reply_to` 相符；回复正文能识别原任务；双方消费记录最终可查询。重复发相同键和正文时，原消息 ID 必须保持不变。暂停收件端再派发一次，确认消息先 `pending`，恢复收件后再处理，不能把 `pending` 当送达。对真实 Codex/Pi 会话的测试应记录版本、使用模式、通过项和未通过项，不保留凭据或真实项目消息。

## 旧项目迁移

先在隔离项目完成四向验收。切换实际项目前停止旧写入端，确认待处理消息和端点状态，做一致的 SQLite 备份，再统一升级两端。新版首次可写打开会将旧队列迁移到 v5，CLI 的 `status` 也会可写打开。若要回退，先停止新版消费者，并保留迁移后的数据库供核对。
