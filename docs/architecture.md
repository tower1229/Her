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
    BPB --> MAIN["主模型推理 (命中当前场景时可直接回答)"]
    MAIN -.->|"历史深查 / 自拍调用"| TR["timeline_resolve\n快速只读模式 0 LLM 返回 consumption\n历史或宏观细化由模型规划"]
    MAIN -.->|"显式状态迁移"| TT["timeline_transition\n结构化 0 LLM / 自然语言由模型规划\n截断旧事件 + 可选 persona_effect (after_tool_call_v2 6 域封闭演化)"]
    MAIN --> REPLY["返回用户回复"]
    REPLY --> AE["agent_end (KeyedAsyncQueue 串行)\n后台 api.runtime.llm.complete 提取隐式事实与视觉细节\n经 event_guard 校验写入 openKeyedStoreV2"]
    AE -->|"下一轮自动命中"| BPB
```

---

## 3. 原生持久化存储（`openKeyedStoreV2`）

OpenClaw 的 `openKeyedStoreV2({ retention: 'retained' })` 保存运行状态。分区取自规范化 agent ID 和工作区绝对路径的 SHA-256 摘要。工具、命令、记忆扩展及 Hook 共用这套归属解析。多个 agent 共用工作区时仍各自隔离。多代理环境中缺少归属或会话与 agent 冲突时拒绝读取，避免回落到其他人的记录。

| Namespace | 键 | 用途 |
|---|---|---|
| `timeline-events-v3` | `<scope>:evt:<isoUtc>:<id>`、`<scope>:id:<id>`、`<scope>:revision` | 事件、ID 索引、提交版本 |
| `timeline-engagement-v3` | `engagement:<scope>` | 使用 `observe` 和 `compareAndApply` 迁移同意状态、预留发送及确认回执 |
| `timeline-persona-cache-v3` | `<scope>:legacy:<sourceHash>:…` | 按来源内容、契约、抽取器和校验器版本复用通过校验的人设 |

时间范围查询使用 `entriesInKeyRange` 每页最多 64 条，下一页排除上一页的最后一个键。活跃态默认回溯 7 天，近期摘要最多 200 条。历史关键词检索限最近 4096 条，评分保留前 15 条。按 ID 查找直接读索引和事件。范围读取失败会向上报告，禁止回退到 `entries()`。

`TimelineEventStore.commitScene` 在事务前读取版本并计算去重、截断与插入。状态工作线程中的 `timeline-operation-api.ts` 在同一事务检查版本，写入事件、索引与新版本。仅在确认版本冲突时重新计算，最多尝试 16 次。后台补录遇到后续同类事件时，补录区间止于后续事件的起点。并发写入的更新场景保留原有开始时间。

升级请先备份宿主状态和工作区。无法证实归属的预览版事件和缓存保留在原键下，不参与新分区查询。v2 同意状态按[迁移规则](./proactive-greeting.md)只读导入。回滚前恢复与旧版本兼容的备份，避免旧版本写入 retained 状态。

---

## 4. OpenClaw `2026.12.21+` 原生扩展点

入口 `index.ts` 使用官方 `definePluginEntry`，通过 `src/runtime/openclaw_plugin_runtime.ts` 注册：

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
| `src/lib/` | 日期、时区、指纹、活动枚举与节假日查询。这里不依赖宿主或存储实例 |
| `src/storage/` | 分区键、`TimelineEventStore`、事务接口和可选 JSONL 跟踪。内存实现仅位于 `src/testing/`，构建时排除 |
| `src/core/` | `event_candidate` 只采纳已知场景字段，按请求时区确定日期。`event_guard` 检查时间、作息、外观和父事件。消费视图、提示词、对话上下文和跟踪各自独立 |
| `src/persona/` | `PERSONA_FIELDS` 定义七个分区的字段类型。资料解析与模型响应共享规范化，缓存必须通过完整校验。`rhythm_windows` 负责时段格式，`persona_effect_exchange` 负责六种跨插件补丁 |
| `src/tools/` | `timeline_resolve` 编排读取和补全，`timeline_resolution_policy` 选择候选，`timeline_resolution_output` 统一结果与计数。`timeline_transition` 在确认写入后才返回人设补丁 |
| `src/runtime/` | `openclaw_plugin_runtime` 注册宿主扩展，`timeline_scope` 解析代理和工作区，`llm_json_client` 处理模型调用、回退和计数。后台抽取和建档钩子分别负责各自触发条件 |
| `src/engagement/` | `engagement_contract` 校验持久化字段，`legacy_migration` 只读导入 v2 同意状态，`engagement_state` 负责 CAS，钩子检查接收者、会话及回执归属 |
| `bin/` 与 `scripts/` | 发布两个 CLI 和共享配置、迁移及任务校验模块。开发环境的打包、同步、模拟模型、Gateway 和发布脚本不随插件安装 |

显式切换、后台抽取、读取补全共用 `prepareTimelineEvent`。处理顺序为输入校验、构建候选、领域检查和存储提交。判断是否写入由调用路径负责，存储层在提交时重新检查并发冲突。新增场景字段应同步更新输入转换、事件类型、消费视图和相应的契约测试。

---

## 6. 关联兄弟项目协同现状与后续方向

三件套冻结契约详见 [Stella 三件套协同契约 v2](./tri-component-contract-v2.md)：

- **Stella-Selfie（`v2.1+`）**：已落地消费 Her v3 `before_prompt_build` 注入的 `[TIMELINE_ACTIVE_SCENE]`（稀疏自拍免二次调用 `timeline_resolve`）、完整消费 `result.consumption.scene` 持久化视觉字段与 `PERSONA_PROFILE.md` 审美先验，并支持建档期初代定妆照生成；后续可进一步探索通过 `generateForPlugin` 与主动陪伴联动随手拍。
- **Zhuang-Yan（`v2.0+`）**：已完成 `openKeyedStoreV2` 权威存储、`PERSONA_PROFILE.md` 扩展导出、`persona_lifecycle_v2` 建档/重建冷启动事件发射，以及通过 OpenClaw 原生 `after_tool_call`（`matcher: ['timeline_transition']`）原子消费全部 6 域封闭演化 Patch（`relocation` / `career_change` / `durable_rhythm_change` / `appearance_style_shift` / `living_environment_change` / `durable_habit_change`）。
