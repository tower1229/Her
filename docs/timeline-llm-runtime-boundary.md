# LLM 与脚本职责边界（v3.0）

> 一句话原则：**LLM 负责理解、表达与语义提取；脚本负责约束、验证、持久化与状态机。**

---

## 1. OpenClaw `>=2026.12.21` 推理合约（`api.runtime.llm.complete`）

v3.0 全面淘汰 `subagent.run` / `waitForRun` / `getSessionMessages` / `deleteSession` 手动会话状态机，所有内部结构化推理统一通过 `src/runtime/llm_json_client.ts` 调用宿主 `api.runtime.llm.complete`：

1. **禁止覆盖目标模型**：OpenClaw `2026.12.21+` 对第三方插件强制禁止传 `model` 参数（会报 `Plugin LLM completion cannot override the target model.`），因此始终复用当前 agent 默认模型。
2. **双模式自动回退**：
   - 优先 `direct` 模式：`responseFormat: { type: 'json_object' }`、`temperature: 0`、`AbortSignal.timeout(timeoutMs)`；
   - 当宿主运行在 CLI/harness 后端不支持 direct 时，自动回退 `execution: { mode: 'isolated-agent-runtime', timeoutMs }` + `outputSchema`；
   - `agent_end` 后台抽取进一步采用轻量配置：`useUtilityModel: true`、`reasoning: 'off'`、`maxTokens: 600`、`allowIsolatedFallback: false`、超时上限 `22s`。
3. **Hook 生命周期约束**：
   - `before_prompt_build` 与 `heartbeat_prompt_contribution` **严格零 LLM**（绝不触发 legacy persona LLM 抽取或推理）。
   - `agent_end` 内必须 `await` 后台队列任务（由 OpenClaw 宿主 `runAgentEndSideEffectsAsync` 异步承载），避免 hook 提前返回触发 `asyncWorkScope` abort 导致 `openKeyedStoreV2` 写入中止。

---

`resolution_summary.llm_calls`、`timeline_transition.llm_calls` 和相应 trace 记录当前工具执行期间实际发起的 `llm.complete` 调用次数，包括人设抽取、失败和 isolated 回退。这个数字不包含宿主主对话或另一次 `agent_end` 的调用。旧人设冷缓存时，慢路径可额外进行最多两轮人设抽取。快速路径只读托管文件、已验证缓存或默认值。

历史关键词匹配最多扫描最近 4096 条，取 15 条匹配，与活跃场景、近 30 天记录按事件 ID 去重。最终只允许模型选择提示中列出的最多 35 个候选。父事件必须匹配当前活跃的宏观事件。提供具体时间时验证日期和偏移量，按请求时区归日并保留毫秒。非法候选不会生成替代事实。

`agent_end` 只读取最后一条用户消息之后的助手回复，跳过控制回复和已使用时间线工具的回合。每段消息最多取 1200 个字符并标记截断，抽取请求最多等待 22 秒，不启用 isolated 回退。

## 2. 职责边界矩阵

| 环节 | LLM 职责 | 脚本职责 |
|---|---|---|
| **热路径读 (`before_prompt_build`)** | 主模型基于注入上下文直接自然回答 | 分页读取 `openKeyedStoreV2` 活跃态 + 近 72h 摘要 + 世界节律/节假日/季节 + `PERSONA_PROFILE.md` + 对话粘性，零 LLM |
| **后台沉淀 (`agent_end`)** | 单次 `llm.complete` 判断是否陈述新生活事实并提取结构化事件与视觉细节 | `KeyedAsyncQueue` 同会话串行化；`event_guard` 校验未来时间/世界节律/同日外观继承；指纹与近期重复幂等去重；写入 `openKeyedStoreV2` |
| **显式状态迁移 (`timeline_transition`)** | 结构化入参时 **0 次 LLM**；仅自然语言 `directive` 需要模型规划 | 秒级截断旧活跃事件、宏观微任务挂载、物理冲突拦截、发射 `after_tool_call_v2` 标准化 `persona_effect`（6 域封闭 Patch + `sha256` digest）供 `Zhuang-Yan` 原子消费 |
| **建档冷启动 (`after_tool_call` / `persona_lifecycle_v2`)** | **0 次 LLM** | 监听 `persona_commit_initialization` / `persona_rebuild_managed_profile`，清缓存、重建时截断旧活跃态，并按角色时区/默认环境/家居穿搭写入首条活跃场景 |
| **历史查询与自拍锚点 (`timeline_resolve`)** | 瞬时场景命中或 `read_only_fast` **0 次 LLM**。历史查询、补全和宏观细化可调用模型 | 中英文 token 评分历史召回、`event_guard` 防递归与节律守卫、构建 `result.consumption.{query, fact, scene, selfie_ready}`、异常遗忘降级 |
| **主动问候 (`engagement`)** | 仅在预检放行时生成 1 条低压力问候 | `openKeyedStoreV2` CAS 状态更新、静默/24h/72h/白天窗口/睡眠洗澡避让/opt-out/单用户守卫全部由纯脚本硬判定 |
