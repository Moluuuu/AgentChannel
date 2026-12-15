# Agent Channel

[![CI](https://github.com/Moluuuu/AgentChannel/actions/workflows/ci.yml/badge.svg)](https://github.com/Moluuuu/AgentChannel/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Moluuuu/AgentChannel)](https://github.com/Moluuuu/AgentChannel/releases/latest)
[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Agent Channel 让同一台电脑上的 Pi 和 Codex App 会话直接协作。** 你跟一个主会话沟通，其他会话在各自的代码目录里接任务、汇报进度、交回结果。

[下载最新版](https://github.com/Moluuuu/AgentChannel/releases/latest) · [安装与升级](docs/installation.md) · [使用手册](docs/operations.md) · [更新日志](CHANGELOG.md)

## 什么时候用

假设登录页面和登录接口分属两个仓库。你可以让主会话把表单验证交给前端会话检查，把接口参数交给后端会话核对，最后汇总两边的发现。整个过程无需在对话之间来回复制消息。

- **自由组队**　每个项目由一个主会话（Leader）协调，其他会话负责执行任务（Worker）。两种角色都可以用 Pi 或 Codex，支持混用，也支持只用一种工具。
- **查看进度**　本地看板显示谁在做什么、哪里卡住了、哪些任务待验收。点开任务就能看到原始请求和回复。
- **消息排队**　接收方忙碌或离线时，普通消息会排队等待。消息和回执保存在本机，关闭看板不影响收发。

## 第一次协作

下面用 Codex App 做 Leader，Pi 做 Worker。需要 Node.js 24+、[Codex 插件](docs/installation.md#首次安装-windows-codex-app-插件)和 [Pi 扩展](docs/installation.md#首次安装-pi)。Codex App 自动收件目前仅在 Windows 上提供预览。

> [!IMPORTANT]
> 从 v0.2.0 升级时，请先按[迁移指南](docs/operations.md#从-v5-升级与回滚)升级已有项目，再连接新版客户端。

### 1. 创建项目目录

在本机创建一个空目录，例如 `D:/Channels/demo`。两个会话用它交换消息，代码仍留在各自的仓库。不同项目使用不同目录。

### 2. 连接两个会话

在 **Codex App** 对话里依次输入以下两条命令，路径换成刚创建的目录。

```text
$agent-channel-desktop start
$agent-channel-desktop connect leader --project "D:/Channels/demo"
```

在 **Pi** 会话里接入同一个项目。

```text
/channel connect worker --project "D:/Channels/demo"
```

### 3. 派发第一个任务

在[本地看板](http://127.0.0.1:4176/)选中 `demo`，将 Codex 自动投递设为 **Active**。保持 Pi 运行，回到 Codex App 对话，试着这样说。

> 请通过 Agent Channel 让 Pi Worker 找到它所在仓库的测试命令，只读文件，不运行测试。收到回复后，告诉我命令和它的出处。

你可以在看板里点开这条任务，核对发出的请求和 Worker 的回复。想换角色或只用一种工具，见[其他接入方式](docs/installation.md#连接与首次验收)。

## 文档与贡献

- [任务管理与看板更新](docs/operations.md) · [命令参考与故障排查](docs/reference.md)
- [支持范围](docs/STATUS.md) · [架构设计](docs/architecture.md) · [安全说明](SECURITY.md)
- [贡献指南](CONTRIBUTING.md) · [报告问题](https://github.com/Moluuuu/AgentChannel/issues/new/choose) · [MIT 许可](LICENSE)
