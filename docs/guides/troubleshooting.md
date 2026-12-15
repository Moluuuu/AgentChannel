# 未收到消息时怎么查

1. 保留原请求 ID，先检查两边是否选择了同一通信目录，Worker 是否仍在忙。
2. Pi 执行 `/channel status`，查看 `connected` 和 `lastError`。确认进程还在运行，必要时用 `pi list` 检查重复安装。
3. Codex App 执行 `$agent-channel-desktop doctor`，检查版本、服务状态和 Hooks。找不到可执行文件时，在 PowerShell 7 运行 `Get-Command codex.exe -CommandType Application`，检查该路径是否支持 `queue --help`。只找到 `codex.ps1` 时，请先解决可执行文件路径问题。
4. 看板打不开时用 `$agent-channel-desktop health` 检查端口和版本。遇到 `EADDRINUSE` 或 `HUB_MISMATCH`，先核实旧服务和待处理任务，不能直接结束进程。
5. 看板能打开但没回复时检查项目是否 Active。只有入队记录时先核对领取情况，避免重复工作。具体见[投递恢复](../reference/codex.md#投递恢复)。

## 从源码目录排查

先设置 `$projectRoot` 为实际通信目录的绝对路径。

```powershell
node cli.mjs status --project-root $projectRoot
node cli.mjs inbox --project-root $projectRoot --agent codex --limit 20
node cli.mjs get --project-root $projectRoot --id '<消息ID>'
node cli.mjs events --project-root $projectRoot --limit 50
```

| 错误/现象 | 处理 |
| --- | --- |
| `ENDPOINT_BUSY` / `reconnecting` | Pi 正在等待旧连接释放，期间会自动重试。若另一个终端仍打开同一 session，在那个终端执行 `/channel disconnect` 或正常退出。当前终端的 `/channel disconnect` 可取消等待 |
| `OWNER_FENCED` | 停止使用旧 owner，确认当前任务归属后重新连接 |
| `LEASE_FENCED` | 原结果不得直接确认；先检查结构化 `error.details.failureReasons` 和消息状态，核实是否已重投或由新 owner 接管，再决定后续操作；不要盲目重发 |
| `disconnected`、`lastError: null` | 还未显式接入。在目标 Pi 会话执行 `/channel connect worker` 并核对显示的项目路径 |
| `UNTRUSTED_PROJECT` / `PROJECT_MISMATCH` | 用 `/channel status` 查看 `lastError` 和 `workspace`，确认项目受信任且当前目录正确后重新连接 |
| `/channel` 未出现或仍显示旧版 `status: null` | 确认项目只有新版入口；`/reload` 后仍无变化时，退出 Pi 进程、恢复原会话，再运行 `/channel connect` |
| `MANAGED_RECEIVER` | 旧绑定仍在占用，按[升级指南](../getting-started/upgrading.md)处理，保留原消息 |
| `QUEUE_FULL` | 排查离线/卡住消费者；已完成/已失败记录不计入容量 |
| `dead` | 查看 `last_error`、审计及历史结果，修复后经人工判断用新幂等键重新发送 |
| Pi 注入失败 | 记录 `PI_INJECTION_FAILED` 并按上限重试，不报告送达成功 |
| 磁盘满、SQLite 损坏、schema 不匹配 | 非零失败；保留数据库供排查，不自动删除、重建或吞掉异常 |

数据库包含消息正文，属于本地协作数据。审计事件只含标识、时间、次数和原因。不会自动删除历史；需要清理或搬迁时由维护者协调停用两端并备份数据库及 WAL/SHM，不能只复制一个正在写入的 SQLite 文件。

升级通道代码或 `src/core/defaults.json` 后，两端使用同一版本。如果 `/reload` 后 Pi 仍使用旧模块，正常退出 Pi 并恢复原会话。测试使用会自动清理的隔离数据库。
