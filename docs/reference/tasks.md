# 任务命令参考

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
