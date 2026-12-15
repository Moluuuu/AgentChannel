# Agent Channel

[![CI](https://github.com/Moluuuu/AgentChannel/actions/workflows/ci.yml/badge.svg)](https://github.com/Moluuuu/AgentChannel/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Moluuuu/AgentChannel)](https://github.com/Moluuuu/AgentChannel/releases/latest)
[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Agent Channel 让同一台电脑上的 Pi 和 Codex App 会话直接协作。** 你跟一个主会话沟通，其他会话在各自的代码目录里接任务、汇报进度、交回结果。

[下载最新版](https://github.com/Moluuuu/AgentChannel/releases/latest) · [安装](docs/getting-started/installation.md) · [第一次通信](docs/getting-started/first-message.md) · [升级](docs/getting-started/upgrading.md) · [更新日志](CHANGELOG.md)

## 什么时候用

假设登录页面和登录接口分属两个仓库。你可以让主会话把表单验证交给前端会话检查，把接口参数交给后端会话核对，最后汇总两边的发现。整个过程无需在对话之间来回复制消息。

- **自由组队**　每个项目由一个主会话（Leader）协调，其他会话负责执行任务（Worker）。两种角色都可以用 Pi 或 Codex，支持混用，也支持只用一种工具。
- **查看进度**　本地看板显示谁在做什么、哪里卡住了、哪些任务待验收。点开任务就能看到原始请求和回复。
- **消息排队**　接收方忙碌或离线时，普通消息会排队等待。消息和回执保存在本机，关闭看板不影响收发。

## 第一次协作

1. [安装 Pi 扩展或 Codex App 插件](docs/getting-started/installation.md)。需要 Node.js 24+。Codex App 自动收件目前为 Windows 预览。
2. 创建一个空的本机目录，打开两个对话。一个任主会话，另一个任执行会话。两个会话都用这个目录通信，代码仍留在各自的工作区。
3. [发送一条 HELLO-AC 测试消息](docs/getting-started/first-message.md)，核对原请求、关联回复和双方回执。

已有项目请先看[升级说明](docs/getting-started/upgrading.md)。从 0.9.0 升到 0.9.1 只需更新 Pi 扩展，原有通信目录和 Codex 插件可以继续使用。

## 日常使用

让主会话分配任务时，可以直接这样说。

> 请通过 Agent Channel 让前端 Worker 检查表单校验，让后端 Worker 核对接口参数。只读文件，收到两边的回复后总结差异。

[项目与成员](docs/guides/projects.md) · [派发与验收](docs/guides/tasks.md) · [查看看板](docs/guides/dashboard.md) · [收不到消息](docs/guides/troubleshooting.md)

## 文档与贡献

- [Pi](docs/reference/pi.md) · [Codex App](docs/reference/codex.md) · [CLI 与消息协议](docs/reference/cli.md)
- [支持范围](docs/STATUS.md) · [架构设计](docs/development/architecture.md) · [安全说明](SECURITY.md)
- [贡献指南](CONTRIBUTING.md) · [报告问题](https://github.com/Moluuuu/AgentChannel/issues/new/choose) · [MIT 许可](LICENSE)

## AI 协作声明

为了让多个开发会话直接分派任务、交回结果，[Moluuuu](https://github.com/Moluuuu) 发起了 Agent Channel，负责产品方向和实际使用验收。从最初的原型到正式发布，以下两个模型先后通过 Codex 参与了设计与开发。

- **GPT-6.2 Sol** 参与设计和实现本地消息队列、投递回执、Pi 扩展与 Codex App 插件，打通了不同工作目录下的会话通信。
- **GPT-6.3 Astra** 参与完善任务分派、进度跟踪与纠偏机制，重构了 Web 看板和项目结构，并验证了 Pi 与 Codex App 的四种收发组合。
