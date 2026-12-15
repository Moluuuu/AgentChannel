# CLI 与消息协议

如果已安装 Codex App 插件，日常收发可直接使用插件。以下命令适用于手动操作或集成其他工具。请勿与已有消费者同时领取同一会话的消息。

## CLI 命令

在源码目录运行 `node cli.mjs help` 查看命令列表。下例使用 PowerShell 7，请替换路径、成员 ID 和模型名称。

除 `web` 外，CLI 命令均单次退出。成功返回 `{"ok":true,"result":...}`；失败返回非零退出码及 `{"ok":false,"error":{"code":...,"message":...}}`。`LEASE_FENCED` 另带 `error.details`，包含失效类别、状态和剩余时限；不包含 owner、session ID 或 lease token 原值。文件正文为 UTF-8。未知命令或多余参数会失败。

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

Agent Channel 的收件箱在项目本地 SQLite 中，通过本节的 CLI 访问。所有通信 CLI 命令都必须显式传 `--project`（兼容 `--project-root`），并先执行 `status` 确认 `result.root`，再用 `inbox --session <memberId>` 查看目标收件箱。

独立使用 CLI 时，接收方在自己的活动轮次执行 `receive` 或 `wait`。已由 Windows Desktop 插件接入且项目为 Active 的会话可由插件自动投递。`register` 建立收件地址，`send` 把消息持久化。若消息为 `pending` 且 `attempts=0`，先检查接收方的连接和交付方式，并保留原幂等键。

## 故障恢复与公告 CLI

`wait` 是有限超时的轮询领取；`recover` 只恢复当前仍有效 owner 原先领取的消息，不创建新租约，也不允许其他消费者抢占。恢复后继续用同一租约确认/回复，避免“领取成功但进程没保存返回值”造成消息被锁到租约超时。

```powershell
$cli = 'D:\path\to\agent-channel\cli.mjs'
$projectRoot = 'D:\path\to\project'
node $cli recover --project-root $projectRoot --owner $channelOwner
node $cli wait --project-root $projectRoot --owner $channelOwner --timeout-ms 30000
node $cli post --project-root $projectRoot --owner $channelOwner --key 'project-update-001' --subject '阶段状态' --body '接口已更新，请检查客户端兼容性。'
node $cli set-model --project-root $projectRoot --owner $channelOwner --model 'provider/model-id'
```

`post` 使用稳定幂等键将公告投递给发布时已登记的其他所有 session，并在观察台按成员分别显示已读和消费确认。Pi 上报 `ctx.model`，Codex Desktop 从近期的 Hook 事件取得模型；手动接入的其他成员可用 `connect --model` 或 `set-model` 提供。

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

只读观察台仅开放 GET，使用只读连接查看队列、成员、任务和公告回执。需要调整自动投递或管理成员时，请使用 Windows Desktop 版控制台。

观察台对同一台机器上的本地用户开放，不提供身份认证。消息正文会显示给能够访问本地页面或项目 SQLite 文件的用户，不要传递密钥、Cookie、凭据或真实 `.env` 值；需要多用户或远程访问时，必须先设计认证和授权，不得直接改为 `0.0.0.0` 监听。

## 消息契约与可靠性

`request` 必须通过关联回复完成，不能单独 ack。`request` 表示需处理的协作请求，`reply` 是关联该请求的唯一终态结果，`notice` 表示无需回复的通知。单条正文最多 64 KiB，总待处理消息最多 1000 条。请求的完成以实际 `reply.outcome` 及其证据为准，队列 `acked` 仅是消费确认。

```text
pending → inflight → acked
             ↓
      pending（退避重试）→ inflight … → dead

request ──reply_to── reply（completed / blocked / failed）
```

- SQLite WAL、FULL 同步、事务和唯一约束实现持久化、原子领取、发送去重及回复与确认的一致性。5 秒数据库忙等待后仍冲突会返回错误，调用者使用相同幂等键重试。
- 普通消息的幂等键不能以 `reply:` 或 `dispatch:` 开头，该前缀保留给关联回复。幂等键在同一发送端内唯一。重试必须保持键和内容相同；内容变化需要新键。同一键内容不同返回 `IDEMPOTENCY_CONFLICT`，不会悄悄覆盖。
- 幂等指纹包含收件 session、正文、任务 ID、父消息、关联回复、结果及公告关联。相同键但任务链不同会返回 `IDEMPOTENCY_CONFLICT`。request 的默认 task ID 由发送 session 与幂等键稳定生成；子任务显式指向 parent 后继承 task ID。
- 手动路径通过 `read` 写入 `read_at`；Desktop 在成功领取时记录已读。`acked_at` 只表示消费确认；手动 ack 不推断已读。离线登记成员也有独立队列项，重连后可领取。
- 旧版本若已用 `reply:` 普通键占用内部键，或留下已确认但无回复的请求，不会自动迁移；核实后使用新幂等键重新发起任务，保留历史记录。
- 每端同时仅有一条处理中消息。领取生成新租约 token；过期 token、过期 owner 都不能续租、确认或提交结果。
- 租约 120 秒，Pi 处理期间每 2 秒检查并续租；初始处理时限为 30 分钟，Desktop 在符合条件的活动续租时可延长至消息过期前。崩溃、退出或重载后可重投；最多 5 次尝试，退避为 1、2、4、8 秒，达到上限进入 `dead`。消息整体 24 小时过期。
- Pi 续租发现已过期时，保留已确认的会话连接，等当前轮次空闲后按队列策略重新领取。旧租约失效后禁止凭它提交结果。
- 超时状态在下一次 `receive` 或 Active 项目的 Desktop 后台调度时结算；查看状态不会改变队列。
- 语义是至少一次交付。注入 Pi 和数据库不是同一事务，崩溃窗口可能重复交付。需要副作用的业务操作仍必须自带幂等机制。
- Pi 正常关闭与 `/reload` 释放端点和租约。异常退出时，恢复方只有在确认持有对应端点的旧本机进程已退出后才立即接回。无法确认时等待心跳过期，`/channel status` 显示 `reconnecting`。
- `reply` 不允许再次 `reply`，扩展收到 `reply/notice` 只确认，避免自动回声。主动新请求应有明确任务边界和新幂等键，不自动互相续派任务。
