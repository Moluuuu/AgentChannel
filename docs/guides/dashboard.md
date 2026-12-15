# 本地看板

使用 Codex 插件时，在 App 里输入 `$agent-channel-desktop start`，打开 [4176 看板](http://127.0.0.1:4176/)。纯 Pi 用户也可以用扩展包内的 [只读观察台](../reference/cli.md#本机只读观察台)查看消息，默认端口为 4173。

| 想知道什么 | 去哪里看 |
| --- | --- |
| 谁在等待、哪里卡住 | 项目概览 → 需要关注 |
| 做了什么、是否已验收 | 任务看板 → 任务详情 |
| 谁给谁发了什么 | 项目成员 → 成员会话 |
| 公告还有谁没读 | 项目群聊 → 公告详情 |

## 单独更新 4176 页面

首次安装照常使用插件和 `$agent-channel-desktop start`。自带页面在没有外置版本时可直接使用。已经安装旧加载器的用户需要先升级一次插件并检查 Hooks。之后只改 `src/web/public/` 中的 HTML、CSS 和 JS 时，从可信的 Agent Channel 仓库根目录执行以下命令，使用 Node.js 24 或以上版本。

```powershell
npm run web:update
npm run web:status
```

仅在需要退回上次页面时执行 `npm run web:rollback`。

更新后刷新浏览器。已打开的页面会继续使用旧版直到刷新。上述命令只处理当前用户 Hub 下的页面版本，不需要重装插件或重启服务。自定义 Hub 使用 `node scripts/update-web.mjs update --hub "C:\Example\Hub"`，路径指向 Hub 数据目录，不能填业务项目目录。默认沿用 `AGENT_CHANNEL_DESKTOP_DATA` 或本机默认 Hub。

命令输出 `current` 和 `previous`，`bundled` 表示插件内置页面。重复发布同一版保留回滚点。首次更新可退回内置页面。浏览器首页响应头 `X-Agent-Channel-UI` 显示实际版本。缺少该响应头时先检查加载器版本。发布前检查本地源文件及 JS 语法，失败会返回非零退出码。外置资源损坏时重新打开首页会使用内置页面，运行状态检查可发现损坏。旧版本保留供未加载完的标签页使用。
