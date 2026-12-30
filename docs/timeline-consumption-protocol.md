# 怎样读取和更新一段场景

[文档首页](README.md) · [选择模式](#先选查询方式) · [读懂结果](#读取返回值) · [走完一次散步](#用一次散步验证读写) · [模型调用边界](timeline-llm-runtime-boundary.md) · [协作接口](tri-component-contract-v2.md)

如果只想知道“现在有没有一段已经记录的活动”，在私聊里发 `/timeline`，或对 `timeline_resolve` 使用 `read_only_fast`。两者都不会为查询调用模型。

## 先选查询方式

| 想做什么 | 输入 | 调用模型 | 能否新增场景 |
| --- | --- | --- | --- |
| 只看当前活跃场景 | `{"mode":"read_only_fast"}` | 不调用 | 否 |
| 从已有记录里找昨晚的活动 | `{"mode":"read_only","query":"昨晚在做什么？"}` | 可能 | 否 |
| 允许结合人物作息补出一段场景 | `{"mode":"allow_generate","query":"现在在做什么？"}` | 可能 | 可以，须通过校验 |

`allow_generate` 是默认模式。已识别的历史、假设和未来问题只读，省略模式也不能借机写入当下。后两种模式需要非空 `query`。当查询明确指向现在且命中活跃的短时场景时，直接返回已有场景。`read_only_fast` 始终查当前状态，即使给了历史问题也不会转做历史检索。它先找短时场景，再看持续事件。

## 读取返回值

工具结果在 `details` 和 `content[0].text` 的 JSON 中提供。解析后先检查 `ok`，再读 `result.consumption`。不要依赖 `episodes[0]`、提示词标签或诊断文本。

```js
function currentScene(payload) {
  if (!payload.ok) throw new Error(payload.error?.code ?? "timeline_error")
  const view = payload.result?.consumption
  if (view?.fact?.status !== "present") return null
  return view.scene ?? null
}
```

| 字段 | 读法 |
| --- | --- |
| `schema_version`、`document_type` | 消费视图为 `1.0`、`timeline.consumption` |
| `query` | 查看 `preset` 和 `resolution_mode`，按需读 `semantic_target`、`collection_scope` 与 `time_interpretation` |
| `fact` | 先查 `status`（`present` 或 `empty`）和 `source_type`。有记录时还可读 `timestamp`、`summary`、`confidence`、`continuity` |
| `scene` | 详情包括 `location`、`activity`、`emotion_primary`、`appearance`、`time_of_day` 和 `summary` |
| `selfie_ready` | 给视觉工具的简短组合，包含 `location`、`activity`、`emotion`、`appearance`、`time_of_day` 和 `summary` |

**解释来源。** `generated` 表示本次刚补出的事件，`canon` 表示本次复用了已有记录，`none` 表示空结果。过去生成并保存的事件在下次复用时也可标为 `canon`，不能据此推断用户参与过。

### 空结果和错误

- `resolution_summary.mode = empty_window` 时，`fact.status` 为 `empty`，不返回 `scene` 或 `selfie_ready`。保留不确定性，不要自动换成可以生成的模式。
- 非法查询、参数类型或模式可返回 `ok: false` 和 `INVALID_INPUT`。修正输入后重试。
- 内部依赖异常可能降级为 `ok: true` 的空结果。请求使用 `trace: true` 时，可在跟踪信息中区分 `INTERNAL_DEGRADED`。不要把空结果当作事件确实没有发生的证明。
- 在 `resolution_summary` 中分别查看 `writes_attempted`、`writes_succeeded` 和 `llm_calls`。只有确认写入才算新增。`already_present` 表示复用已存记录。

## 什么时候直接使用已有上下文

“你好”或一般任务只需回答当前问题。Her 在 `prependSystemContext` 中提供简短指引，有活动时可附 `[TIMELINE_SILENT_BACKGROUND]`。不要主动报备地点、衣服或灯光。

问及时间、近况、场景、穿着、自拍或切换时，`prependContext` 可附 `[TIMELINE_V3_CONTEXT]`。有活跃短时场景或持续活动时，会生成包含场景 ID、地点、活动、外观和光线等细节的 `[TIMELINE_ACTIVE_SCENE]`。近期窗口默认 72 小时，[可配置](architecture.md#运行配置)。已足够回答时不必再调用工具。

## 视觉消费者怎样取值

先检查 `ok === true` 且 `result.consumption.fact.status === "present"`。优先取 `scene.location` 的近景和 `scene` 的结构化地理字段。`selfie_ready.location` 为兼容旧消费者可能含城市前缀，不要把它整段转交给图像模型。原生 Stella 经预检后调用 [SceneProvider v2](tri-component-contract-v2.md#视觉工具如何接入) 的 `observeCurrent`，接收下表中适合取景的字段子集。旧版接口拍摄当前画面用 `read_only_fast`。历史回忆用 `read_only` 和原始锚点。`intent: "previous"` 按原事件 ID 和观察时间重新构图。

| 用途 | 可选字段 |
| --- | --- |
| 时间与地点 | `event_id`、`city`、`city_id`、`city_selector`、`calendar_date`、`local_timestamp`、`observed_timestamp`、`timezone`、`season`、`time_of_day`、`daylight_phase`、`estimated_duration_minutes` |
| 连贯性 | `activity_mode`、`continuity_relation`、`appearance_change_expected`、`appearance_change_reason` |
| 画面 | `emotion_secondary`、`environment_mood`、`social_context`、`location_props`、`lighting_hint`、`framing_hint` |
| 长事件中的一段 | `parent_event_tag`、`parent_event_phase`、`parent_event_progress` |

`local_timestamp` 是活动起始时刻，`observed_timestamp` 是观察时刻。当前视图的当地日期、季节和光照按后者计算。同一活动可从黄昏延续到夜晚。相机采用提供的明暗和实际穿着。

城市由[离线表](../assets/cities.md)复核。已有记录缺少城市、重名或时区冲突时，省略城市和依赖它的地标，不从现在的档案倒推过去或旅行地点。只在同一长事件内且未指定新城市时沿用父事件已核实的地点。城市和时间不证明天气或用户位置。Her 不会在建档时自动生成或写入头像。

## 一场旅行为什么可以包含多段活动

没有父事件、预计时长严格超过阈值（默认 120 分钟）的记录属于持续事件。系统默认向前查 7 天内仍在进行的事件，近期窗口更长时会扩大扫描范围。是否仍在进行取决于开始、预计时长和实际结束时间。

只读快查可能返回整段旅行。允许生成时，可将“正在车站等车”作为当前阶段。`parent_event_tag` 必须对应当前活跃的父事件 ID。`parent_event_phase` 描述阶段，`parent_event_progress` 范围为 0 到 1。已带父标记的阶段不再递归拆分。

当下观察只细化“工作中”这类信息不足的持续活动，不拆分已确认的行程。子事件沿用父事件的地点和穿着，结束时间不晚于父事件。沿用已有的取景条件和经核实的公共场所时，缺失的字段直接省略，保证记录能写入宿主的 JSON 存储。下一次提问和拍照共用这段细节。

## 明确切换场景

用户明确要求改变正在做的事时才使用 `timeline_transition`。例如“陪我散步半小时”。以下是工具输入。在隔离工作区试用，避免中断正在进行的真实场景。

```json
{
  "location": "河边步道",
  "action": "沿河散步",
  "activityMode": "leisure",
  "estimatedDurationMinutes": 30,
  "mode": "interrupt"
}
```

结构化输入同时给出非空的 `location` 和 `action`，无需模型规划。只填一个、留空或类型错误都将拒绝，即使另有 `directive`。若只有自然语言指令，可传 `{"directive":"陪我散步半小时"}`，由模型规划并交给程序校验。

- `interrupt` 中断原场景。`append` 追加场景。省略 `mode` 时，有活跃短时场景则中断，否则追加。
- `insert_micro_task` 在当前持续事件中插入短时活动，没有活跃父事件时拒绝。
- 核对 `ok` 和 `transition.event_id` 后再描述变化。只有用户已经确认的长期变化才考虑[六种人物补丁](tri-component-contract-v2.md#六类允许的补丁)。一次散步无需修改长期习惯。

## 用一次散步验证读写

沿用上面的散步示例。在一份空时间线中，假设上海时间 14:20 开始散步，期间没有其他活动写入。

| 时刻 | 操作 | 预期结果 |
| --- | --- | --- |
| 14:19 | 用 `read_only_fast` 查当前场景 | `fact.status` 为 `empty`，没有 `scene` |
| 14:20 | 提交上面的 `timeline_transition` | `ok: true`，取得 `transition.event_id`。工具内部的 `llm_calls` 为 0 |
| 14:35 | 再用 `read_only_fast` 查询 | `scene.event_id` 与提交的 ID 一致，地点是河边步道，活动是沿河散步 |
| 15:05 | 散步已结束，再次快查 | 恢复为空。若要查刚才的散步，改用带有问题的 `read_only` |

14:35 的读取结果节选如下。下列字段在工具结果的 `result.consumption` 内，写入时的 `action` 到这里叫 `activity`。

```json
{
  "fact": { "status": "present", "source_type": "canon" },
  "scene": {
    "location": "河边步道",
    "activity": "沿河散步",
    "estimated_duration_minutes": 30
  }
}
```

三次快查都不会调用模型或新增记录。由对话模型决定是否调用工具的成本另计。以上步骤无需庄颜、问候任务或视觉工具。
