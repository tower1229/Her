# Stella 三件套协同契约 v2（C-1 Frozen Contract）

本文档为 **`Zhuang-Yan`（`persona-plugin@2.0+`）**、**`Her`（`stella-timeline-plugin@3.0+`）** 与 **`Stella-Selfie`（`stella-selfie@2.1+`）** 在 OpenClaw `>=2026.12.21` 上的统一跨项目协议规范。三边严格遵循以下字段名、类型与哈希规则。

---

## 1. 封闭演化 Patch 契约（6 域，`after_tool_call_v2`）

### 1.1 传输机制
- OpenClaw `2026.12.21` 禁止第三方插件内部调用 `api.runtime.gateway.request(...)`。
- 反向演化（`Her → Zhuang-Yan`）统一通过 OpenClaw 原生 Typed Hook **`after_tool_call`**（`matcher: ["timeline_transition"]`）投递。
- Her 在 `timeline_transition` 工具结果 `event.result.details.transition.persona_effect`（及 `JSON.parse(event.result.content[0].text).transition.persona_effect`）中发射：

```json
{
  "protocol": "after_tool_call_v2",
  "transition_event_id": "trans-179820999999901",
  "patch": { "...": "..." },
  "patch_digest": "sha256:<hex>",
  "workspace_dir": "<resolved absolute workspace path>",
  "agent_id": "main"
}
```

### 1.2 6 个允许的封闭 Patch 域（`additionalProperties: false`）

1. **`relocation`**（已有）：
   ```ts
   { type: "relocation"; city: string; country?: string; timezone?: string }
   ```
2. **`career_change`**（已有）：
   ```ts
   { type: "career_change"; occupation_style: string }
   ```
3. **`durable_rhythm_change`**（已有）：
   ```ts
   {
     type: "durable_rhythm_change";
     windows: Record<
       "sleep" | "breakfast" | "lunch" | "dinner" | "work_or_study" | "exercise" | "errands" | "nightlife",
       { start: string; end: string } | { start: string; end: string }[] | { ranges: { start: string; end: string }[] }
     >;
   }
   ```
4. **`appearance_style_shift`**（新增 — 至少提供 1 个非空字段）：
   ```ts
   {
     type: "appearance_style_shift";
     default_home_style?: string;
     default_outing_style?: string;
     default_exercise_style?: string;
     aesthetic_bias?: string;
     style_constraints_add?: string[];
     style_constraints_remove?: string[];
   }
   ```
5. **`living_environment_change`**（新增 — 至少提供 1 个非空字段）：
   ```ts
   {
     type: "living_environment_change";
     base_environment?: string;
     common_zones_add?: string[];
     common_zones_remove?: string[];
     plausible_locations_add?: string[];
   }
   ```
6. **`durable_habit_change`**（新增 — 至少提供 1 个非空字段）：
   ```ts
   {
     type: "durable_habit_change";
     long_term_habits_add?: string[];
     long_term_habits_remove?: string[];
     durable_commitments_add?: string[];
     important_non_temporal_facts_add?: string[];
     plausible_activities_add?: string[];
   }
   ```

### 1.3 规范化与 `patch_digest` 字节级一致规则
1. 所有标量字符串执行 `.trim()`；空字符串视作未提供并省略该键。
2. 所有字符串数组执行 `.map((s) => s.trim()).filter(Boolean)` 并按首次出现顺序去重；空数组视作未提供并省略该键。
3. `patch_digest` = `"sha256:" + sha256Hex(stableJson(normalizedPatch))`，其中 `stableJson` 对对象键按字典序排序、数组保持顺序。

---

## 2. `persona/PERSONA_PROFILE.md` 扩展导出与消费契约

`Zhuang-Yan` 在写入或演化 `persona/PERSONA_PROFILE.md` 时，除既有 8 大区块外，须稳定保留以下键值（供 `Her` 与 `Stella-Selfie` 零 LLM 解析）：

| 区块 | 必须稳定保留的扩展字段 | 下游消费者 |
| :--- | :--- | :--- |
| `## Meta` | `schema_version`, `home_city`, `home_country`, `home_timezone`, `persona_id`, `primary_language` | `Her`（时区/国家节假日）、`Stella-Selfie`（城市锚点） |
| `## Identity` | `display_name`, `age`, `gender`, `mbti`, `life_stage`, `mobility_radius`, `occupation_style`, `living_style`, `base_environment`, `common_zones`, `routine_context` | `Her`（生活半径）、`Stella-Selfie`（年龄/性别/默认环境） |
| `## Soul` | `temperament`, `emotional_style`, `social_style`, `cognitive_style`, `values`, `aesthetic_bias`, `closeness_preference` (`reserved \| respectful \| proactive`) | `Her`（主动问候频率与语气）、`Stella-Selfie`（摄影与滤镜审美） |
| `## Appearance Tendencies` | `default_home_style`, `default_outing_style`, `default_exercise_style`, `change_triggers`, `non_triggers`, `style_constraints`, `appearance_priority` | `Her`（穿搭连贯守卫）、`Stella-Selfie`（默认穿搭与风格约束） |
| `## Stable Memory` | `long_term_habits`, `long_term_preferences`, `durable_commitments`, `recurring_patterns`, `important_non_temporal_facts` | `Her`（日常时间线与主动问候话题种子） |
| `## Daily Rhythm Tendencies` | `weekday_bias`, `weekend_bias`, `morning_bias`, `afternoon_bias`, `evening_bias`, `late_night_bias`, `world_rhythm_constraints` | `Her`（睡眠窗/作息护栏与主动问候静默窗） |
| `## Scene Anchors` | `plausible_locations`, `plausible_activities`, `rare_but_possible_scenes`, `implausible_or_rare_locations`, `implausible_or_rare_activities` | `Her`（人设违和护栏与场景抽样） |

---

## 3. 建档冷启动生命周期契约（`persona_lifecycle_v2`）

`Zhuang-Yan` 的 `persona_commit_initialization` 与 `persona_rebuild_managed_profile` 在成功落盘后，在工具返回 JSON（`event.result.details.lifecycle_event` 及 `content[0].text`）中附带：

```json
{
  "protocol": "persona_lifecycle_v2",
  "action": "initialized",
  "revision": 1,
  "workspace_dir": "<resolved absolute workspace path>",
  "agent_id": "main",
  "home_city": "Hangzhou",
  "home_country": "CN",
  "home_timezone": "Asia/Shanghai",
  "base_environment": "采光极佳的个人温馨公寓",
  "default_home_style": "浅米色针织家居服",
  "avatar_missing": true,
  "avatar_prompt_seed": {
    "display_name": "Stella",
    "age": "26",
    "gender": "Female",
    "life_stage": "young_professional",
    "aesthetic_bias": "暖阳自然胶片感",
    "default_outing_style": "浅色针织开衫配高腰牛仔裤",
    "base_environment": "采光极佳的个人温馨公寓",
    "home_city": "Hangzhou"
  }
}
```

- **`Her` 消费方式**：注册 `api.on("after_tool_call", ..., { matcher: ["persona_commit_initialization", "persona_rebuild_managed_profile"] })`；收到事件后清除本地 profile 缓存，`rebuilt` 时截断旧活跃事件，并零 LLM 按角色 `home_timezone` 与 `base_environment` + `default_home_style` 写入首条初始活跃时间线事件。
- **`Stella-Selfie` 消费方式**：当 `avatar_missing === true` 且由建档流程显式触发时，基于 `avatar_prompt_seed` 生成初代定妆照写入 `assets/` 并仅定点更新 `IDENTITY.md` 的 `Avatar:` 行。
