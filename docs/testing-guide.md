# Her v3.0 测试体系与验收指南

> 适用：`stella-timeline-plugin` v3.0（OpenClaw `>=2026.12.21`，Node `>=24`）

---

## 1. 四层自动化测试体系

| 层级 | 命令 | 覆盖范围 |
|---|---|---|
| **L1 领域纯逻辑单测** | `npm run test:unit` | 世界节律、节假日、南北半球季节、凌晨高耗能拦截、自定义 `world_rhythm_constraints`、外观继承与换装触发、场景多样性、宏观事件防递归、消费视图构建、对话粘性、主动问候判定 |
| **L2 存储与运行时契约测试** | `npm run test:unit` | `TimelineEventStore`（`openKeyedStoreV2` 范围查询/未来事件防御/7 天宏观回溯/秒级截断/去重）、`EngagementStateStore` CAS 并发、`LlmJsonClient`（禁止 `model` 覆盖 + direct/isolated 回退）、`background_extractor`、`openclaw_plugin_runtime`（零 LLM 热路径 + `KeyedAsyncQueue` 串行） |
| **L3 三方联动与 CLI 集成测试** | `npm run test:unit` | `Stella-Selfie` `result.consumption.{query,fact,scene,selfie_ready}` 契约、`Zhuang-Yan v2.0` `after_tool_call_v2` 发射契约与 `PERSONA_PROFILE.md` 热更新加载、`setup` / `doctor` 零遗留文件验证 |
| **L4 真实 OpenClaw `2026.12.21` 宿主 Smoke + Gateway E2E** | `npm run test:smoke` / `npm run test:e2e` | 真实 `npm pack` 发布包加载、6 个 typed hooks、`openKeyedStoreV2` 重载持久化、权限门禁、隔离 Gateway + Mock Provider 全链路（`agent_end` 异步沉淀 → `Stella-Selfie` 零 LLM 锚点 → `before_prompt_build` 零工具直答 → 显式零 LLM 状态迁移 → 零 `memory/` 与 `HEARTBEAT.md` 写入） |

一键本地验证门禁：

```bash
npm run verify      # typecheck + build + L1/L2/L3 全部 Jest 测试
npm run test:smoke  # L4 发布包真实 OpenClaw 2026.12.21 加载/持久化/权限门禁
npm run test:e2e    # L4 含真实隔离 Gateway 全链路端到端验证
```

---

## 2. 核心测试文件映射

| 测试文件 | 覆盖验收项 |
|---|---|
| `src/core/world_rhythm.test.ts` | 深夜睡眠/健身/逛街拦截、用餐窗、工作日/周末/节假日、南北半球季节翻转、自定义作息 |
| `src/core/consumption_view.test.ts` | `Stella-Selfie` `selfie_ready` 与持久化视觉字段（光线/构图/道具/宏观阶段）、空窗遗忘语义 |
| `src/core/event_guard_and_prompt.test.ts` | 宏观事件防递归、场景多样性、静态/动态 Prompt 注入（`[TIMELINE_ACTIVE_SCENE]`）、对话粘性 |
| `src/storage/timeline_event_store.test.ts` | `openKeyedStoreV2` 范围查询、未来事件防御、7 天跨日宏观回溯、秒级截断与去重 |
| `src/tools/timeline_resolve.test.ts` | `INVALID_INPUT`、Sparse `"现在"` 零 LLM 秒回、`read_only_fast` 30m 防抖、60 天前 Token 历史深查、`read_only` 禁写、宏观细化、错误降级 |
| `src/tools/timeline_transition.test.ts` | 结构化零 LLM 迁移、连续多次切换、宏观微任务插入、自然语言 `directive` 规划与拒绝、`Zhuang-Yan` `relocation` 闭环 |
| `src/runtime/llm_json_client.test.ts` | 禁止 `model` 覆盖、direct `responseFormat` 透传、isolated `outputSchema` 回退 |
| `src/runtime/background_extractor.test.ts` | `agent_end` 隐式事实与视觉细节提取、重复幂等过滤、节律 Guard 拦截 |
| `src/runtime/openclaw_plugin_runtime.test.ts` | 全量扩展点注册（2 工具 + 6 typed hooks + 记忆扩展 + `/timeline`）、`before_prompt_build` 严禁 LLM 与意图分层、`agent_end` 同会话串行队列、跨 Hook `workspaceDir` 规范化 |
| `src/runtime/persona_lifecycle_hook.test.ts` | `Zhuang-Yan` `persona_lifecycle_v2` `after_tool_call` 建档/重建冷启动首条时间线初始化、旧事件截断与异常安全跳过 |
| `src/persona/persona_effect_exchange.test.ts` | `Zhuang-Yan v2.0` `after_tool_call_v2` 6 域封闭 Patch 规范化（含 8 键作息窗校验）、确定性 `sha256` 摘要与载荷封装 |
| `src/engagement/*.test.ts` | CAS 并发、频控/惩罚/白天窗口/睡眠洗澡避让/Persona 睡眠窗与亲密偏好倍率、opt-out/opt-in、单用户守卫、pending 关联校验与超时自愈 |
| `src/integration/cli_setup_doctor.test.ts` | `setup` / `doctor` 零 `HEARTBEAT.md`/`AGENTS.md`/`SOUL.md`/`memory/` 写入、`--enable-proactive-greeting` 同步配置 `heartbeat`、旧配置迁移与遗留项诊断 |
| `src/integration/manifest_contract.test.ts` | `package.json`、`openclaw.plugin.json`、`plugin_metadata.ts`、`SKILL.md` 与 `setup` 配置白名单一致性守卫 |
| `scripts/run-openclaw-smoke.mjs` | 真实 `OpenClaw 2026.12.21` 发布包加载、重载持久化、权限门禁与 Gateway 全链路 E2E |
