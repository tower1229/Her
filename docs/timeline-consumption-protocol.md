# 生活记录与查询

## 从空时间线开始

在本人私聊中优先使用已提供的连续性信息。缺失或需要核实时用 `timeline_resolve({})` 读取 `baseRevision`。以下是两次独立的 `timeline_transition` 输入。实际调用使用刚刚读到的版本，每次成功后可沿用返回的 `committedRevision`。

```json
[
  {"baseRevision":0,"action":"试戴摊位上的手染围巾，转过身看了看。","appearance":"灰外套和蓝绿围巾","location":"河边的集市"},
  {"baseRevision":1,"action":"把围巾递还摊主，帮旁边的老人捡起一盒活字。","appearance":"灰外套"}
]
```

`action` 最长 1500，`location` 最长 300，`appearance` 最长 700。可选 `location_props` 最多 12 项，每项最长 120。`mirror` 仅在明确知道环境有无可用镜面时填 `available` 或 `unavailable`。可用 `city_id` 指定[已核实的目录城市](../assets/cities.md)。不确定的地方只写地点。`estimated_duration_minutes` 是正整数，有效期默认 30 分钟。每次都是完整的当下快照，省略项不会自动继承。

宿主重投同一私聊、角色、运行和调用编号时，Her 先核验受众，再比对已经提交的快照。相同输入返回原 `eventId`、`timestamp`、`committedRevision` 和 `replay: true`。同一编号更换输入返回 `changed`。同一运行中更换调用编号、仍使用同一基线及同一组规范化业务字段时，按实际提交的事件返回原回执。无法判断前次结果时先查询时间线。

## 回看

只查当前使用空参数。需要刚刚提交的结果时提供 `kind: "current"` 与 `eventId`。历史可用 `kind: "history"`，配合 `eventId` 和可选 `observedAt`，或 `at` 时间点、`from` 和 `to` 的时间范围。时间含 UTC 偏移量。`query` 只调整可见候选的先后。候选至多八条，需选择确切 ID。当前没有有效事件时返回空。旧 `read_only` 和 `read_only_fast` 仍为只读，`allow_generate` 无效。

`present` 含 `consumption.query`、`fact`、`scene`。场景只包含事件 ID、时间、时区、活动及有依据的可见字段。`empty` 是成功读取的空白，`select_event` 需要选择，`changed` 需重新核对，权限和存储错误不要当作空白。写入结果未知时先查明。后续操作依赖某个结果时，Agent 还要确认这次行动确实实现了目标。

## 同进程共享

受信任的本地插件可从 `Symbol.for("openclaw.ecosystem.published-scenes.v1")` 的 Map 按 `scene_ref` 的首段定位发布实例，只调用 `resolvePublished(ref, invocation)`。可选的 `readTool` 是发布者公开的只读工具名。需要跨轮重取时，Agent 可按宿主实际提供的工具说明指定原事件与观察时间。绑定的字段是 `agentId / workspace / sessionKey / sessionId / runId / channel / sender / account`。读者要从本次受信工具上下文独立核实并构造这些值。工作区用真实路径，Windows 下统一小写。返回 `{ok:true,kind,scene}` 或 `{ok:false,code}`，其中失败可为 `expired / changed / unavailable`。

原始结果最多存在 180 秒，每个发布者最多保留 256 项。回合结束、卸载、切换会话和现状变化都会限制使用。历史观察按原时刻复核。引用不能查询其他事件，也不授予任何外发权限。受信任的进程内约定无法隔离恶意原生代码。
