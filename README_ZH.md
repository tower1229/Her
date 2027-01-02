# Her · 给 OpenClaw Agent 的生活时间线

[English](README.md) · **简体中文** · [文档](docs/README.md) · [安装与升级](docs/install.md)

<img src="assets/icon.png" alt="Her" width="80" height="80" align="right">

> “你刚才试的蓝围巾，后来留下了吗？”

Agent 可以记下试戴、归还，或决定明天再去。生活由 Agent 在对话中推进。Her 在核实本人私聊后提供当下观察与历史记录。没有互动时不补写生活、不调模型、不发消息。

## 开始使用

在本人的私密 WebChat 中输入 `/timeline` 查看当前记录。新安装可以是空白。安装并启用后，Agent 就能自行决定是否记录。试着说“披上那条蓝围巾看看，然后还给摊主”。稍后回顾发生过什么。再聊一个无关话题，检查有没有多余记录。

当前记录过长时，`/timeline` 先省去重复摘要。完整场景仍放不下时返回 `display_too_large`。原始记录和 `timeline_resolve` 工具结果保留全部字段。

| 能力 | 用法 |
| --- | --- |
| `timeline_resolve` | 读取当前或历史观察及版本。可将本轮已发布的单次观察交给受信任的本地读者。 |
| `timeline_transition` | 提交 `baseRevision` 与自由书写的 `action`，只补充确定的细节。未提供的穿着、地点保持未知。 |

虚构购物不产生真实交易。Agent 也可能误解一段引用或假设。如需只读，可在 OpenClaw 策略中禁用 `timeline_transition`。详见[边界](docs/timeline-llm-runtime-boundary.md)和[调用示例](docs/timeline-consumption-protocol.md)。

## 从本地安装

需要 OpenClaw `>=2026.12.21`，Node.js `>=24.22.1 <25 || >=26.12.1`。先备份配置、工作区与宿主状态，检查源码和插件请求的能力。在仓库根目录执行以下命令，按实际情况替换工作区路径。

```sh
npm ci --ignore-scripts
npm run verify
npm pack --offline --ignore-scripts
openclaw plugins install ./stella-timeline-plugin-5.0.0.tgz --accept-capabilities
openclaw plugins enable stella-timeline-plugin
node bin/openclaw-timeline-doctor.mjs --workspace "$HOME/.openclaw/workspace"
```

重启 Gateway 并开始新的私聊。Her 可单独使用，默认尝试读取工作区[公开人格档案](docs/PERSONA_PROFILE.md)。无需指定参与生活的 Agent，也无需复制 Skill。

UTF-8 档案上限为 1 MiB。HTML 注释可单独成行或跟在完整的字段值之后。主会话优先读取最近追加的四条长期习惯，按原文顺序展示。

## 从旧版升级

v5 取消逐次确认和 Agent 名单。若选择 `legacy`，仅使用上次明确导入的有效快照。详见[迁移与回退](docs/install.md)。

v4 取消主动问候、整轮提取和查询补景。先停止旧实例，检查宿主的在途投递，保留旧退订记录。setup 只清理已废弃的插件选项，不改宿主任务。升级前请看[迁移说明](docs/proactive-greeting.md)。沿用原包名以兼容现有存储。

[架构](docs/architecture.md) · [测试](docs/testing-guide.md) · [更新记录](CHANGELOG.md) · [许可](LICENSE)
