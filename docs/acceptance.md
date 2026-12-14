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

## Codex App 生命周期验收

在隔离 Hub 中安装带 Hooks 的插件，使用已获授权的两个原有测试会话。让用户审阅插件后执行 `$agent-channel-desktop hooks`。核对九个事件的启用和信任状态。再从 Worker 执行一次无副作用的命令，核对该成员的最新事件、时间、模型和忙闲变化。仅发现事件或队列通知成功，不能证明 Hook 已执行。

1. 保持 Worker 忙碌，派发一条普通请求。确认当前轮次未被打断，空闲后才领取，重复通知不会产生第二条回复。
2. 用有持续活动的测试任务跨过初始租约，期间不手动续租。核对同一消息的 `execution.renewed` 时间、尝试次数和双方 ACK。若未观察到真实事件，停止该项测试。
3. 单独验证遗漏一次回复的情况。Stop 最多提醒一次，补交原任务的真实结果后不再提醒。再检查已完成和被中断的轮次不会被要求重做。
4. 等待收件箱清空，重启相同构建的隔离 Hub。再次检查 `hooks`，确认信任状态仍然有效。用同一条新请求联合复验长任务和漏回复恢复，核对首次领取、自动续租、一次提醒、一条关联回复及双方的 ACK。用 `reply_to` 匹配消息，区分首次成功和重投后成功。
5. 标记 Done 后检查不再主动打开会话。测试结束后停止隔离 Hub 并移除临时插件，保留正式安装。

## 旧项目迁移

升级前停用旧写入端并保留待处理项。按[操作手册](operations.md)验证 v5 备份、显式升级、空写入窗口回滚和新增消息后拒绝回滚。确认旧请求、关联回复、已读时间、确认时间、领取次数均不变。
