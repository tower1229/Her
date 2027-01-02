# 模型、资料与私聊边界

Agent 在对话中决定生活。Her 提供当地时间、版本、当前或过去的观察和有限的人物倾向。提示与工具结果会进入当前会话模型。日常生活、查询和上下文构建不额外请求模型，不发送主动问候。宿主自己的文件加载、会话和记忆保留策略独立生效。

`personaSource` 可在 `plugins.entries.stella-timeline-plugin.config` 指定。三种来源均保留自主生活。

| 值 | 读取行为 |
| --- | --- |
| `profile`（默认） | 读取本工作区公开的 [PROFILE v1](PERSONA_PROFILE.md)。无效时不使用。 |
| `none` | 不读取任何人物档案。 |
| `legacy` | 仅读本 Agent 与工作区内最近一次有效的显式导入快照。缺失、损坏或旧缓存无法定位时自由生活。 |

来源之间不自动回退。只有选择 `legacy` 后在本人 WebChat 执行 `/timeline import-legacy` 才会读旧 SOUL、MEMORY、IDENTITY 并按需交给宿主模型提取。资料可能含隐私，每次导入最多一次模型请求，可能收费。失败保留原有效快照。修改原文件后需再次主动导入。用 `/timeline` 查看快照状态。

没有可信私密受众时，WebChat 自动提示依靠同一运行、同一工作区和同一私聊的本人证明。已有 `ownerDeviceId` 继续限定此路径。宿主禁止会话访问、提示修改或读取时不注入。群聊、后台和转发不接收私密上下文。要限制写入可通过宿主禁用 `timeline_transition`。
