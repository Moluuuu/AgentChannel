# Agent Channel 0.8 操作手册

下载、校验安装包和更换旧插件请先阅读[安装与升级指南](installation.md)。

## 从同一项目协作

使用 Node.js 24 以上版本。选本机已有的普通目录作为通信根。它可以独立于所有工作区。Pi 与 Codex 使用同一个绝对路径。一个项目最多一位 Leader，角色和宿主无关。不同项目使用不同目录。

- Pi 在可信工作区运行 `/channel connect leader --project "D:/Channels/demo"`，其他会话将角色换成 `worker`。已确认的持久会话在恢复时自动接回。`/channel disconnect` 取消自动接回。
- Windows Codex App 在每个目标对话使用 `$agent-channel-desktop connect worker --project "D:/Channels/demo"`。同样支持 `leader`。首次使用默认插件时审阅 Settings → Hooks。每台机器只需一个 Hub。用 `$agent-channel-desktop start` 启动，在本机 Web 选择项目并设 Active。
- 个人会话的原生提示不上传。Web 记录经通道派发的任务正文、参与人、消息与回执。任务树显示父子关系，点进任务查看依赖与变更记录。成员页展示收发方向，点击群聊公告可分别核对每人的已读和确认。成员页补取最近 200 条，群聊展示最近 50 条，选中任务会补取该任务完整消息链。
- 关闭 Web 不影响调度。Done 停止新的 Desktop 通知、打开和活动续租。已提交的通知仍可能到达，Pi 独立工作。切换 Done 前先确认长任务可自行续租。

## 单独更新 4176 页面

首次安装照常使用插件和 `$agent-channel-desktop start`。自带页面在没有外置版本时可直接使用。已经安装旧加载器的用户需要先升级一次插件并检查 Hooks。之后只改 `public/` 中的 HTML、CSS 和 JS 时，从可信的 Agent Channel 仓库根目录执行以下命令，使用 Node.js 24 或以上版本。

```powershell
npm run web:update
npm run web:status
# 需要退回上次页面时
npm run web:rollback
```

更新后刷新浏览器。已打开的页面会继续使用旧版直到刷新。上述命令只处理当前用户 Hub 下的页面版本，不需要重装插件或重启服务。自定义 Hub 使用 `node web-ui.mjs update --hub "C:\Example\Hub"`，路径指向 Hub 数据目录，不能填业务项目目录。默认沿用 `AGENT_CHANNEL_DESKTOP_DATA` 或本机默认 Hub。

命令输出 `current` 和 `previous`，`bundled` 表示插件内置页面。重复发布同一版保留回滚点。首次更新可退回内置页面。浏览器首页响应头 `X-Agent-Channel-UI` 显示实际版本。缺少该响应头时先检查加载器版本。发布前检查本地源文件及 JS 语法，失败会返回非零退出码。外置资源损坏时重新打开首页会使用内置页面，运行状态检查可发现损坏。旧版本保留供未加载完的标签页使用。

## 通用任务操作

Pi 直接调用 `agent_channel_task` 或 `/channel task <JSON>`。Codex 插件技能使用 `task <project-id> '<JSON>'`。在 CLI 使用 `node cli.mjs task --project <root> --owner <owner> --body '<JSON>'`，进度和停止确认另需对应的 `--lease`。先从 status 获取 member ID。不要把 owner 或 lease 粘贴给其他会话。

```json
{"action":"create","worker":"<member-id>","key":"issue-42-a","title":"复核接口","body":"列出兼容性问题","priority":1}
```

相同的 key 和参数可安全重试。普通请求按到达顺序处理，优先级 1 只超过未领取的普通消息。纠偏后的替代指令优先于两者。可选 `parent`、`dependencies` 和 Unix 毫秒 `deadline`。父任务验收前要先验收或取消子任务。前置任务全部验收后才释放依赖。未开始的任务在结算时超时失败，执行中的任务显示逾期，保持原任务运行。

```json
{"action":"list"}
{"action":"show","id":"<task-id>"}
{"action":"progress","id":"<task-id>","revision":2,"message":"<message-id>","attempt":1,"progress":40,"direction":"核对返回字段","blocker":"等待测试样例"}
{"action":"correct","id":"<task-id>","revision":3,"message":"<message-id>","attempt":1,"reason":"只检查读接口"}
```

每次以 show 返回的当前字段为准。Worker 进度变更会给 Leader 投递关联通知，通知和回复都要 ACK。已提交的 completed 进入 review，Leader 另行 accept 或 reject。失败和阻塞可 retry。pause 后 resume，reassign 需要新 worker，cancel 会保留历史。所有管理动作需要 id、revision 和 reason，正在执行时还需要 message 与 attempt。完成结果与消息 ACK 彼此独立。

正在执行的停止类指令先进入 stopping。Pi 仅在能匹配当前注入消息、没有其他待处理输入时请求终止本轮，结束后交接。Desktop 依赖受信 Hooks 和匹配的活动轮次，在新工具调用前拒绝继续，在工具返回后提示结束，由 Stop 确认。不会强杀正在执行的程序，也不能撤销外部副作用。没有可靠终态时保留旧任务，租约失效转 uncertain。先核实旧操作实际结束，再明确 resume 或 reassign。禁止盲目重发。

## 安装检查与登录启动

源码目录运行 `node cli.mjs version`，Pi 用 `/channel version` 或 `/channel doctor`。Codex 用 `$agent-channel-desktop doctor --project "D:/Channels/demo"` 查看安装版、当前运行构建是否匹配、Hooks、数据库和过期租约。仅看到进程或 trusted 仍需核对真实事件、领取和回执。

登录启动默认为关。对已安装插件入口执行 `login plan` 预览，`login status` 检查。经本机用户确认后执行 `login enable` 创建该用户的 Windows 启动快捷方式，`login disable` 仅移除目标完全匹配的一项。升级插件、变更安装路径、端口或 Node 路径前用原入口先停用。启动使用登录环境里的 PowerShell 7 与 Codex 可执行文件。

## 从 v5 升级与回滚

1. 暂停派发，等正在执行的任务完成并确认，再在 Web 选择 Done，避免提前停止自动续租。停止 Hub 与所有写入端。保留待处理消息，关闭自动接回前确认已保存的绑定。先在隔离项目验证两端版本。
2. 从 0.8 源码目录运行下列命令。doctor 只读。升级前端点必须离线，不能有 inflight。upgrade 在本项目私有目录生成一致的 SQLite 备份并检查完整性、外键和原有表的内容。妥善保护备份，禁止提交到 Git。
3. 若暂不切换，在首次新写入前回滚。rollback 校验项目根、v5 备份、原表内容及空任务表，仅撤销新增结构。已有新工作时拒绝回滚，保持 v6 并向前修复。切勿直接覆盖数据库。
4. 确认使用 v6 后，一次切换所有写入端，再接回会话、启动新 Hub、核对历史与队列、恢复 Active。v3 至 v5 可供只读观察。旧于 v5 的项目先用对应旧版离线迁移到 v5。

```powershell
$root = 'D:/Channels/demo'
node cli.mjs doctor --project $root
# 仅当 database 为 5、online 为 0 且没有 inflight 时继续。
$change = node cli.mjs upgrade --project $root | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or -not $change.result.verified) { throw '升级未通过校验' }
$change.result
node cli.mjs doctor --project $root
```

若选择撤销本次升级，在原 PowerShell 窗口、尚未重新接入任何客户端前单独执行以下命令。

```powershell
node cli.mjs rollback --project $root --file $change.result.snapshot
```

安装版 Desktop 也支持 `upgrade --project <root>` 和 `rollback --project <root> <backup>`。任何一侧都不应通过 connect 自动升级 v5。
