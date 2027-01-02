# 可选人物档案

在工作区 `persona/PERSONA_PROFILE.md` 放置手写文件，或使用其他工具导出的 v1 资料。以下是最小实用示例。

```markdown
# PERSONA_PROFILE

## Meta
- schema_version: 1.0
- home_city: Kyoto
- home_timezone: Asia/Tokyo

## Identity
- occupation_style: Independent editor

## Soul
- temperament: 会把杂志《今天》留在窗台，喜欢在纸上改稿。
```

加上 Stable Memory、Daily Rhythm Tendencies、Appearance Tendencies、Scene Anchors、Constraint Rules，合计支持八节。档案须为 UTF-8 普通文件，最多 1 MiB，按整个文件的字节数计。旧版资料提取仍限每个文件 256 KiB。未知字段和重复的可选字段会被跳过。重复章节、版本歧义或读取失败时，Her 不采用这份档案。

HTML 注释可以单独成行、跨行，也可跟在完整的字段值后。例如 `- occupation_style: 茶师 <!-- 备注 -->` 只保留“茶师”。注释中的章节、字段、列表项和 YAML 围栏都不参与解析。缩进子项只有在已声明的列表下才生效。遇到嵌套、未配对的注释或结束标记后同一行仍有正文时，整份档案不参与本次读取。主会话只可获得有限的倾向。工作、作息和常住地都无法证明此刻发生的事情。

### v1 长度与提示预算

列表项按去除首尾空白后的 UTF-16 长度计。220、221、480 和 1024 单元均可接受。超过 1024 或内容重复的项会被逐项省略，解析诊断只包含字段标识。含逗号的列表项使用缩进列表逐行填写。旧资料提取另有每项 220 单元的限制。

常住地、职业、作息与其他倾向合计使用最多 4500 个序列化 JSON 单元。日常安排取前四项。长期习惯按追加顺序取最后四项。超出总预算时优先保留常住地、职业和作息时段，再从各列表轮流选取完整条目。习惯优先给新条目留空间，选中的条目仍按档案顺序展示。上下文中的 `tendenciesLimited: true` 表示存在省略。原档案不变。

默认读取此档案。可在插件配置中用 `personaSource` 选择资料来源。仅限[可靠的私聊](timeline-llm-runtime-boundary.md)。缺档、禁用或资料无效时仍能自主生活。不会因此改读旧文件。
