# Timeline 下游消费协议（v3.0）

> 目的：定义聊天层、`Stella-Selfie` 与 `Zhuang-Yan` 消费及联动 Her v3.0 的稳定协议。

---

## 1. 面向 `Stella-Selfie` 与视觉下游的消费协议（`result.consumption`）

`timeline_resolve` 在成功返回且存在 `result` 时，稳定消费入口为 `result.consumption`（下游**不要**依赖 `episodes[0]`、`trace` 或 `notes`）。

### 1.1 零 LLM 快路径与增强视觉锚点

下游需要保证零调用时，使用 `timeline_resolve({ mode: "read_only_fast" })`。该模式允许省略 `query`，优先读取瞬时场景，再读取宏观场景。空窗返回 `empty_window`，不会触发人设抽取或生成。默认模式的当前态查询只有命中瞬时场景时保证零调用。结构化 `timeline_transition` 同时传入非空 `location` 与 `action` 也保证零调用。只填一项、类型错误或字段为空时，即便同时提供 `directive` 也会拒绝，避免触发额外的模型调用或写入。

`timeline_resolve` 只接受 `allow_generate`、`read_only` 和 `read_only_fast`。非法输入返回 `INVALID_INPUT`。依赖不可用时可能返回 `empty_window`，开启 `trace` 可查看 `INTERNAL_DEGRADED`。写入计数分别记录尝试与确认，调用方只应把确认成功的事件视为已新增。

- 当 `Stella-Selfie` 针对 Sparse 自拍请求调用 `timeline_resolve({ query: "现在" })` 或 `mode: "read_only_fast"`，且存在未过期的活跃瞬时事件时：
  - **0 次 LLM 调用**，从 `openKeyedStoreV2` 返回完整 `result.consumption`。
- v3.0 在 `TimelineEventV3` 中**原生持久化**了视觉字段（包括聊天结束后 `agent_end` 异步沉淀的细节），不再仅靠临时正则推导：
  - `consumption.selfie_ready`：`location`（含城市锚点）、`activity`、`emotion`、`appearance`、`time_of_day`、`summary`
  - `consumption.scene`：除基础字段外，稳定提供 `city`、`calendar_date`、`local_timestamp`、`timezone`、`activity_mode`、`continuity_relation`、`environment_mood`、`social_context`、`appearance_change_expected`、`appearance_change_reason`、`location_props`、`lighting_hint`、`framing_hint`、`estimated_duration_minutes`、`event_id`、`parent_event_tag`、`parent_event_phase`、`parent_event_progress`
  - `consumption.fact`：`status`（`present` | `empty`）、`source_type`（`canon` | `generated` | `none`）、`timestamp`、`summary`、`confidence`、`continuity`

### 1.2 空窗与错误降级语义
- `empty_window` 时仅返回 `query` 与 `fact`（`status: "empty"`），不含 `scene` / `selfie_ready`，下游应解释为“记不太清”或回退默认自拍规则。
- 除空 `query` 返回 `ok: false`（`INVALID_INPUT`）外，内部异常统一降级为 `ok: true` + `empty_window`。

### 1.3 `before_prompt_build` 意图分层紧凑注入
`before_prompt_build` 按用户意图分层注入（严格零 LLM）：
- 普通打招呼或与时间/场景/穿搭/自拍无关的轮次：仅在 `prependSystemContext` 注入静默背景原则与紧凑 `[TIMELINE_SILENT_BACKGROUND]`（避免过度主动报备场景）。
- 涉及时间、近况、穿搭、自拍或状态切换的轮次：在 `prependContext` 注入完整 `[TIMELINE_V3_CONTEXT]`，其中包含 `[TIMELINE_ACTIVE_SCENE]` 紧凑视觉锚点（含 `event_id`、`location`、`activity`、`appearance`、`emotion`、`time_of_day`、`lighting`、`framing`、`props`、`parent_event`）。`Stella-Selfie v2.1+` 可直接复用该锚点实现零工具直出。

### 1.4 宏观事件细化（`estimated_duration_minutes > 120`）
- 长时间持续事件（搬家、旅行等）在 7 天回溯窗口内保持活跃。
- 细化阶段通过 `parent_event_tag` 精确引用父事件的 `event_id`，并携带 `parent_event_phase` 与 `parent_event_progress`（`0.0–1.0`）。
- 防递归守卫：已带 `parent_event_tag` 的细化阶段绝不会被二次细化；父事件过期后不再作为父背景。

---

## 2. 面向 `Zhuang-Yan` 的双向联动协议

### 2.1 正向（Zhuang-Yan → Her）
- **Tier 1（优先）**：Her 零 LLM 解析 `Zhuang-Yan v2.0` 原子导出的 `persona/PERSONA_PROFILE.md` → `PersonaContractV1`（含 `home_city`、`occupation_style`、`world_rhythm_constraints`、外观/场景/亲密偏好等扩展字段），按文件 `(ino, mtimeNs, ctimeNs, size)` 内存缓存，文件更新后下轮刷新。托管资料损坏时使用默认值，不会因此发送旧版资料给模型。
- **建档冷启动（`after_tool_call` / `persona_lifecycle_v2`）**：Her 监听 `persona_commit_initialization` 与 `persona_rebuild_managed_profile`，收到 `lifecycle_event` 后清除本地 profile 缓存，`rebuilt` 时截断旧活跃事件，并零 LLM 按角色 `home_timezone`、`base_environment` 与 `default_home_style` 写入首条初始活跃时间线事件。
- **Tier 2（老工作区兜底）**：缺失 `PERSONA_PROFILE.md` 时降级读取 `SOUL.md` / `MEMORY.md` / `IDENTITY.md`，通过 `api.runtime.llm.complete` 抽取并缓存到 `openKeyedStoreV2`（`timeline-persona-cache-v3`）。

### 2.2 反向（Her → Zhuang-Yan：OpenClaw 原生 `after_tool_call` 钩子）
OpenClaw `2026.12.21` 仅允许 bundled / trusted official 插件调用 `api.runtime.gateway.request`，第三方插件间演化统一采用 OpenClaw 原生 Typed Hook `after_tool_call`（`matcher: ["timeline_transition"]`），支持 6 个封闭演化域（完整定义见 [Stella 三件套协同契约 v2](./tri-component-contract-v2.md)）：
- `relocation`：`{ type: "relocation", city, country?, timezone? }`
- `career_change`：`{ type: "career_change", occupation_style }`
- `durable_rhythm_change`：`{ type: "durable_rhythm_change", windows }`（允许 8 个活动键：`sleep` / `breakfast` / `lunch` / `dinner` / `work_or_study` / `exercise` / `errands` / `nightlife`）
- `appearance_style_shift`：`{ type: "appearance_style_shift", default_home_style?, default_outing_style?, default_exercise_style?, aesthetic_bias?, style_constraints_add?, style_constraints_remove? }`
- `living_environment_change`：`{ type: "living_environment_change", base_environment?, common_zones_add?, common_zones_remove?, plausible_locations_add? }`
- `durable_habit_change`：`{ type: "durable_habit_change", long_term_habits_add?, long_term_habits_remove?, durable_commitments_add?, important_non_temporal_facts_add?, plausible_activities_add? }`

执行顺序（零磁盘邮箱、零轮询、零 `.timeline-effects/` 临时文件、零额外 LLM 调用）：
1. Her 的 `timeline_transition` 先将新事件原子写入 `openKeyedStoreV2` 并截断被中断的旧活跃事件，清除本地 profile memo。
2. Her 在工具返回 JSON 中带出标准化载荷 `transition.persona_effect`（`protocol: "after_tool_call_v2"`、`transition_event_id`、`patch`、`patch_digest`、`workspace_dir`、`agent_id`）。
3. OpenClaw 宿主在工具返回后自动触发 `Zhuang-Yan` 的 `after_tool_call` 监听器；`Zhuang-Yan` 校验 patch 合法性与 `patch_digest` 后，在工作区串行队列中通过单次 CAS（`applyDirectEffectAndSync`）原子提交演化，递增 `revision` 并同步导出 `persona/PERSONA_PROFILE.md` 与 `IDENTITY.md`。
