# 升级与回滚

## 从 0.9.0 更新 Pi

**0.9.1 的修复都在 Pi 端。** 继续使用 Schema v6。无需迁移队列、停用看板、重装 Codex 插件或重新信任 Hooks。只用 Codex 的用户可以跳过这个版本。

1. 在各个 Pi 工作区运行 `pi list`，记下 Agent Channel 的旧安装来源和安装范围。保留原目录并另存本地改动。请勿覆盖原目录或复制旧版通信模块到新版。
2. 按[安装 Pi 扩展](installation.md#pi)下载、校验并解压到新目录。完成预检，在「注册扩展」前停下。
3. 暂停新派发，等相关 Pi 会话交回当前任务并完成确认。正常退出这些 Pi 进程，保留会话绑定。不要运行 `/channel disconnect`，它会关闭自动接回。无需删除待处理消息。
4. 执行 `pi remove "<旧安装来源>"` 取消旧注册，再按[安装页](installation.md#pi)的「注册扩展」执行 `pi install`。若原来仅在项目内安装，两条命令都加 `-l` 并在原工作区执行。用 `pi list` 确认仅有一份扩展。
5. 回到原工作区恢复 Leader 和 Worker 会话。执行 `/channel version` 核对 `0.9.1` 和 `settled-v2`，再用 `/channel status` 确认角色、通信目录和连接状态。需要验证时，在独立目录里跑一次[首次通信](first-message.md)。

若需回退，等会话空闲后退出，取消新包注册，再用保留的旧来源执行 `pi install`。只切换扩展，保留当前队列和新增回执。

## 从 0.8.0 或更早版本升级

已是 Schema v6 的项目无需迁移。只更新看板请看[独立更新页面](../guides/dashboard.md)。

### 先检查旧绑定

在 0.9.1 源码或 Pi 包根目录，运行 `node cli.mjs doctor --project "D:/Channels/demo"`。换成自己的通信目录。检查 `database`、`integrity` 和 `legacyBindings`。

0.9.0 移除了 Supervisor 和独立手动 Skill。若 `legacyBindings` 非空，请暂停升级，使用[原版本操作指南](https://github.com/Moluuuu/AgentChannel/blob/v0.8.0/README.md)完成旧任务、核对回执并停用对应的托管绑定。无法核实执行结果时保留原环境和未处理消息。新版不会强行接管旧线程。普通 Codex App 用户只需安装 Desktop 插件，无需额外手动 Skill。

### 切换步骤

备份应保存在独立的本机目录。待所有写入端停止后，整体备份每个通信目录里的 `.agent-channel/` 和 Hub 数据目录。单独保留自定义状态栏等本地改动，勿直接覆盖新版的通用模块。

1. 保留旧安装包、通信根目录和 Hub 数据目录。若配置了登录启动，先用旧入口停用。暂停派发，等正在处理的消息完成并确认，再将项目设为 Done。记录待处理数量，无需清空队列。
2. 正常退出 Pi 写入端及旧服务。0.8.0 及之后的 Hub 可用 `$agent-channel-desktop stop`。v0.2.0 的前台 `serve` 可在其终端按 Ctrl+C。对于旧后台实例，核对 4176 的监听进程及其命令行，仅停止已确认的旧版 Agent Channel 服务。不要按进程名批量结束 Node 或 Codex。
3. 解压本版本源码，在源码根目录对**每个通信根**运行 `node cli.mjs doctor --project "D:/Channels/demo"`。v5 项目按[离线迁移与回滚](#从-v5-升级与回滚)操作，保存返回的备份路径。v6 无需重复升级。更早版本先用兼容旧版升级到 v5。不要用新建空目录替代旧项目。
4. 验证历史和队列后再更换所有写入端。若旧市场专供本插件使用，先执行 `codex plugin remove agent-channel-desktop@agent-channel-local`，再执行 `codex plugin marketplace remove agent-channel-local`，然后按[首次安装步骤](installation.md)加载新的市场目录。Pi 使用 `pi remove <原安装来源>` 移除旧包注册，再安装新版。保留独立的个人主题和本地修改，避免直接覆盖自定义目录。
5. 用新插件启动 Hub，重新审阅发生变化的 Hooks，正常恢复原会话，核对版本、绑定、历史消息与待领取数量。确认正常后按原设置恢复 Active，按需重新启用登录启动。出现 `PROJECT_BUSY` 时等待消费者退出并处理未确认的领取，不要强行覆盖数据库。
6. 只有升级后尚无新写入且原备份与项目匹配时，才可使用 `rollback` 回退队列。若新工作已经到达，请保留 v6 并向前修复。

## 从 v5 升级与回滚

1. 暂停派发，等正在执行的任务完成并确认，再在 Web 选择 Done，避免提前停止自动续租。停止 Hub 与所有写入端。保留待处理消息，关闭自动接回前确认已保存的绑定。先在隔离项目验证两端版本。
2. 从 0.9.1 源码目录运行下列命令。doctor 只读。升级前端点必须离线，不能有 inflight。upgrade 在本项目私有目录生成一致的 SQLite 备份并检查完整性、外键和原有表的内容。妥善保护备份，禁止提交到 Git。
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
