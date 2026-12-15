# 在 Pi 的 Zentui 模型行添加状态

Sakura Cyberdeck 的 Zentui 编辑器在输入框内绘制模型、供应商和思考强度。Agent Channel 在同一行右对齐 `AC`，左侧仍显示模型信息。Pi 的 `ctx.ui.setWidget()` 可以在输入区上方或下方添加独立组件。`ctx.ui.setStatus()` 把状态交给 footer，两者都没有指定模型行位置的参数。

## Agent Channel 的状态字样

| 状态 | 显示 | 字重和颜色 |
| --- | --- | --- |
| 扩展已加载，尚未连接 | `AC` | 灰色 |
| 主动断开或连接失效 | `AC · dis` | 灰色 |
| 已连接，空闲 | `AC · demo` | `AC` 用主题强调色加粗，通信目录名用普通字重 |
| 正在处理消息 | `AC · a1b2c3d4` | 主题强调色加粗，显示消息 ID 前八位 |
| 消息未确认，等待重投 | `AC · wait` | 黄色 |
| 正在恢复连接，旧端点仍占用 | `AC · wait!` | 黄色 |
| 消息租约已失效 | `AC · re` | 黄色 |
| 消息进入异常队列 | `AC · err` | 红色加粗 |
| 接入命令失败，当前未连接 | `AC` | 红色 |

## 给其他扩展的实现参考

1. 在扩展入口注入 `@earendil-works/pi-tui` 的 `visibleWidth`。用它测量终端列宽，ANSI 颜色序列和 CJK 字符都能正确计宽。然后用 Pi 的 `ctx.ui.getEditorComponent()` 取得现有工厂。
2. 只在工厂带 `Symbol.for('pi-zentui.editor-factory')` 时调用 `ctx.ui.setEditorComponent()` 安装包装工厂。保留工厂的属性，包括 Zentui 的标记和基础编辑器引用。调用原工厂创建组件，再包装该实例的 `render(width)`。其余编辑器行为由原组件处理。
3. 调用原 `render(width)` 后，寻找带 `\x1b[28m\x1b[28m` 的那一行。这个 ANSI 标记由 Zentui 加到模型信息上。用 `theme.style()` 按状态渲染文字，按可见宽度补空格，让状态右对齐并留一列边距。行内已有 Vim 模式时，保留它并放到 `AC` 左边。宽度不足时先缩为 `AC`，仍放不下就保留原行。
4. 状态变化时用包装工厂拿到的 `tui.requestRender()` 请求重绘。`session_start` 初始化状态，`resources_discover` 再检查一次工厂，以覆盖主题稍后安装编辑器的情况。退出时仅在当前工厂仍是自己的包装时恢复原工厂。其他主题通过 `ctx.ui.setWidget()` 显示同一状态。

`src/adapters/pi/adapter.mjs` 负责把连接和消息事件映射成状态。`src/adapters/pi/indicator.mjs` 负责渲染与排版。自定义扩展可以沿用这种分工。若要显示多个扩展的状态，建议让一个包装工厂负责整行排版，再合并各扩展的短标签，避免每个扩展独立计算右边距。

工厂和行标记是 Zentui 当前实现的约定。升级 Sakura Cyberdeck 后，在临时 Pi 会话确认模型行右端、窄终端、自动补全和 Vim 模式。标签若来自工作目录、分支或外部数据，先去掉终端控制字符，再用主题方法加样式。
