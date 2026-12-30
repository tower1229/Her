# Her 插件运行时

清单中的插件 ID 为 `stella-timeline-plugin`，随包技能位于 `skills/timeline-skill/SKILL.md`。从 `index.ts` 跟到 `src/runtime/openclaw_plugin_runtime.ts` 的 `registerTimelineV3Plugin`，按问题定位工具或 Hook。

## 按变化选择验证

- **生活与穿搭**。购物和行程见 `src/core/life_scene.ts`、`src/runtime/life_window.ts`。结合 `src/lib/inherit-appearance.ts` 检查当日穿搭继承和换装原因。区分当前无活跃事件、允许模型补全以及回复后的提取，见[时间线架构](../../../../docs/architecture.md)。
- **原生拍照**。只有独立插件 Stella 注册 `stella_selfie`。Her 的 `src/runtime/scene_provider_bridge.ts` 通过进程内 `SceneProvider v2` 提供 `observeCurrent` 和只读回看，兼容 `SceneProvider v1` 只读访问。检查 `src/runtime/current_scene.ts` 和 `scripts/interaction/observe-gateway.mjs` 的首句自拍、同轮问拍和过期追问。用 `src/runtime/scene_provider_bridge.test.ts` 检查工作区、一次性凭证和本轮转场绑定。用 `src/tools/life_scene.test.ts` 和 `scripts/interaction/photo-gateway.mjs` 验证换装、行程和回图。
- **查询与显式变更**。先检查本轮 `[TIMELINE_V3_CONTEXT]` 或 `[TIMELINE_ACTIVE_SCENE]` 是否已提供事实。`timeline_resolve` 查当前场景用 `read_only_fast`，查历史用 `read_only` 与原始时间线索。核对 `result.consumption.fact.status`，空结果不能编造记录。只有明确变更才走 `timeline_transition`。纯当前自拍须由相机预检后再向 Her 请求观察。拉近上一张用 `intent: "previous"` 只读回看。见 `src/tools/timeline_boundaries.test.ts`。
- **注入和异步提取**。核对 `before_prompt_build`、`after_tool_call` 与 `agent_end` 的执行顺序、Agent 隔离和去重。检查采访与初始化轮次的跳过条件，防止后台提取重复写入。见 `src/runtime/openclaw_plugin_runtime.test.ts` 和 `src/runtime/background_extractor.test.ts`。
- **上下游**。按 `docs/tri-component-contract-v2.md` 区分庄颜的人格变更和 Stella 的相机访问和 Her 的当下观察。交互偏好不能替代主动联系授权。主动问候还要核对 `docs/proactive-greeting.md` 的预检与静默条件。

宿主注册或安装行为变化时，先构建再按 `CONTRIBUTING.md` 使用 `npm run test:e2e` 验证隔离 Gateway 和模拟模型。跨组件联调另查 `docs/interaction-acceptance.md`。

## 验证宿主兼容性

- 对照 `package.json` 的 `devDependencies.openclaw`、`peerDependencies.openclaw`、`openclaw.compat.pluginApi` 和 `openclaw.build.openclawVersion`。比较锁文件、`node_modules/openclaw/package.json` 与实际 Gateway，版本不一致时按[版本核对方法](compatibility.md)处理。
- 从仓库根运行 `npm run typecheck`，让项目自身的 TypeScript 对照本地 SDK 检查真实注册入口和回调。`npm run verify` 还会构建并运行单元测试，构建会替换 `dist/`。区分编译通过、模拟调用和宿主集成结果。
- 涉及交互偏好协议时按 `CONTRIBUTING.md` 对照 `docs/protocols/interaction-preferences/v1/` 完整快照，在本仓库执行 `node docs/protocols/interaction-preferences/v1/examples/verify.mjs`。各仓库必须能独立验证，不能导入相邻项目的私有实现。
