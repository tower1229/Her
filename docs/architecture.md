# Her v3.0 系统架构说明

> 版本：`3.0.0`
> 宿主基线：**OpenClaw `>=2026.12.21`**（Node `>=24`）
> 核心边界：**LLM 负责理解、表达与语义提取；脚本负责约束、验证、持久化与状态机。**

---

## 1. 系统定位与经典 Stella 三件套协同

Her（`stella-timeline-plugin`）是 OpenClaw 的原生时间现实层与主动陪伴引擎。它与另外两个独立项目共同构成完整的经典 Stella 体验：

```mermaid
flowchart LR
    ZY["Zhuang-Yan\n(persona-plugin + persona-skill)\n她是谁：受管静态人格档案"]
    HER["Her v3.0\n(stella-timeline-plugin)\n她在经历什么：动态时间现实与主动陪伴"]
    SS["Stella-Selfie\n(stella-selfie)\n她此刻长什么样：人脸一致的场景出图"]

    ZY -->|"正向：persona/PERSONA_PROFILE.md -> PersonaContractV1\n+ after_tool_call (persona_lifecycle_v2 建档冷启动)"| HER
    HER -->|"反向：after_tool_call_v2\n(timeline_transition 6 域封闭 persona_effect)"| ZY
    HER -->|"视觉锚点：timeline_resolve -> result.consumption.{selfie_ready, scene}\n+ before_prompt_build [TIMELINE_ACTIVE_SCENE]"| SS
    ZY -.->|"IDENTITY.md (Avatar / AvatarsDir / Home City)"| SS
```

---

## 2. 运行时双轨数据流（路线 B）

v3.0 彻底移除了 v2 时代的多层 Subagent 串行会话编排与 `memory/YYYY-MM-DD.md` 文本日记，转为**热路径零 LLM 直推 + 后台异步沉淀 + 结构化原生存储**：

```mermaid
flowchart TD
    U["用户消息"] --> MR["typed hook: message_received\n更新 engagement_state (CAS)"]
    MR --> BPB["before_prompt_build (严格零 LLM，意图分层)\n普通闲聊：prependSystemContext (静默背景原则 + SILENT_BACKGROUND)\n时间/场景/自拍：+ prependContext (活跃态 / 视觉锚点 / 近72h / 世界节律 / 人设)"]
    BPB --> MAIN["主模型推理 (90% 日常问句单轮直答，0 工具)"]
    MAIN -.->|"历史深查 / 自拍调用"| TR["timeline_resolve\n当前态 0 LLM 秒回 consumption\n历史/宏观细化单次 llm.complete"]
    MAIN -.->|"显式状态迁移"| TT["timeline_transition\n结构化 0 LLM / 自然语言单次 llm.complete\n截断旧事件 + 可选 persona_effect (after_tool_call_v2 6 域封闭演化)"]
    MAIN --> REPLY["返回用户回复"]
    REPLY --> AE["agent_end (KeyedAsyncQueue 串行)\n后台 api.runtime.llm.complete 提取隐式事实与视觉细节\n经 event_guard 校验写入 openKeyedStoreV2"]
    AE -->|"下一轮自动命中"| BPB
```

---

## 3. 原生持久化存储（`openKeyedStoreV2`）

v3.0 不再读写任何 `memory/YYYY-MM-DD.md`、`memory/engagement_state.json`、`HEARTBEAT.md` 或 `.timeline-cache/` 散落文件，全部运行态收纳进 OpenClaw 宿主 `api.runtime.state.openKeyedStoreV2({ retention: 'retained' })`：

| Namespace | Key 规范 | 职责 |
|---|---|---|
| `timeline-events-v3` | `evt:<isoUtc>:<event_id>` | 结构化 `TimelineEventV3`（支持 `entriesInKeyRange` 字典序范围查询、7 天宏观回溯、秒级时长截断、幂等去重） |
| `timeline-engagement-v3` | `engagement:<workspaceHash>` | 主动问候运行态（`observe` + `compareAndApply` 原子 CAS 并发安全） |
| `timeline-persona-cache-v3` | `legacy:<sourceHash>:...` | 无 `PERSONA_PROFILE.md` 时的 legacy 三文件抽取缓存 |

---

## 4. OpenClaw `2026.12.21+` 原生扩展点

入口 [index.ts](../index.ts) 使用官方 `definePluginEntry`，通过 [openclaw_plugin_runtime.ts](../src/runtime/openclaw_plugin_runtime.ts) 注册：

- **2 个工具**（均声明 `outputSchema`）：`timeline_resolve`、`timeline_transition`
- **6 个 typed hooks**：`before_prompt_build`、`agent_end`、`heartbeat_prompt_contribution`、`after_tool_call`（`matcher: ['persona_commit_initialization', 'persona_rebuild_managed_profile']`）、`message_received`、`message_sent`
- **非独占记忆扩展**（不占用排他的 `memory` / `contextEngine` slot）：
  - `api.registerMemoryPromptSupplement`（替代侵入式改写 `AGENTS.md`/`SOUL.md`）
  - `api.registerMemoryCorpusSupplement`（向宿主记忆语料补充结构化时间线）
- **会话与指令扩展**：
  - `api.session.state.registerSessionExtension('timeline_active')`
  - `api.registerCommand('timeline')`（零 LLM 实时查看当前状态）

---

## 5. 模块分层

| 目录 | 职责 |
|---|---|
| `src/storage/` | `KeyedStoreV2Like` 适配层、`TimelineEventStore`、可选 JSONL `trace_log` |
| `src/core/` | `world_rhythm`（节律/节假日/季节/自定义作息）、`consumption_view`（视觉消费协议）、`event_guard`（合法性/外观/防递归/多样性）、`prompt_context`、`conversation_context`、`trace` |
| `src/persona/` | `PERSONA_PROFILE.md` 零 LLM 解析、legacy 抽取与缓存、`Zhuang-Yan` `after_tool_call_v2` 6 域封闭 Patch 规范化、摘要与载荷构建 |
| `src/tools/` | `timeline_resolve`（零 LLM 当前态 + Token 历史召回 + 单次 `llm.complete`）、`timeline_transition`（零 LLM 结构化 + 单次 `llm.complete` + `after_tool_call_v2` `persona_effect` 发射） |
| `src/runtime/` | `llm_json_client`（`api.runtime.llm.complete` 封装）、`background_extractor`（`agent_end` 隐式提取）、`persona_lifecycle_hook`（`after_tool_call` 建档/重建冷启动首条时间线初始化）、`openclaw_plugin_runtime` |
| `src/engagement/` | 主动问候 v3 状态机、判定引擎（含睡眠/洗澡避让）与 typed hooks |

---

## 6. 关联兄弟项目协同现状与后续方向

三件套冻结契约详见 [Stella 三件套协同契约 v2](./tri-component-contract-v2.md)：

- **Stella-Selfie（`v2.1+`）**：已落地消费 Her v3 `before_prompt_build` 注入的 `[TIMELINE_ACTIVE_SCENE]`（稀疏自拍免二次调用 `timeline_resolve`）、完整消费 `result.consumption.scene` 持久化视觉字段与 `PERSONA_PROFILE.md` 审美先验，并支持建档期初代定妆照生成；后续可进一步探索通过 `generateForPlugin` 与主动陪伴联动随手拍。
- **Zhuang-Yan（`v2.0+`）**：已完成 `openKeyedStoreV2` 权威存储、`PERSONA_PROFILE.md` 扩展导出、`persona_lifecycle_v2` 建档/重建冷启动事件发射，以及通过 OpenClaw 原生 `after_tool_call`（`matcher: ['timeline_transition']`）原子消费全部 6 域封闭演化 Patch（`relocation` / `career_change` / `durable_rhythm_change` / `appearance_style_shift` / `living_environment_change` / `durable_habit_change`）。
