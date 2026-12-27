# Her 插件运行时

清单中的插件 ID 为 `stella-timeline-plugin`，随包技能位于 `skills/timeline-skill/SKILL.md`。从 `index.ts` 跟到 `src/runtime/openclaw_plugin_runtime.ts` 的 `registerTimelineV3Plugin`，按问题定位工具或 Hook。

## 按变化选择验证

本轮旅行与购物按 `src/core/life_scene.ts` 建立场景，`src/runtime/life_window.ts` 在正常交互时推进时间。启用联动后，`src/runtime/selfie.ts` 注册 `stella_selfie` 并把当前轮转场结果交给相机。用 `src/tools/life_scene.test.ts` 和 `scripts/interaction/photo-gateway.mjs` 验证换装、行程和回图。

`src/camera/` 是随仓快照。`node scripts/vendor-stella.mjs` 只核对摘要。仅在需要更新快照时传入已审查的 Stella 仓库路径，再检查差异并运行 `npm run verify`。

- **查询与显式变更**。先检查本轮 `[TIMELINE_V3_CONTEXT]` 或 `[TIMELINE_ACTIVE_SCENE]` 是否已提供事实。`timeline_resolve` 查当前场景用 `read_only_fast`，查历史用 `read_only` 与原始时间线索。核对 `result.consumption.fact.status`，空结果不能编造记录。只有明确变更才走 `timeline_transition`。照片或构图调整本身不触发状态写入。见 `src/tools/timeline_boundaries.test.ts`。
- **注入和异步提取**。核对 `before_prompt_build`、`after_tool_call` 与 `agent_end` 的执行顺序、Agent 隔离和去重。检查采访与初始化轮次的跳过条件，防止后台提取重复写入。见 `src/runtime/openclaw_plugin_runtime.test.ts` 和 `src/runtime/background_extractor.test.ts`。
- **上下游**。按 `docs/tri-component-contract-v2.md` 区分庄颜的人格变更和 Stella 的只读场景消费。交互偏好不能替代主动联系授权。主动问候还要核对 `docs/proactive-greeting.md` 的预检与静默条件。

宿主注册或安装行为变化时，先构建再按 `CONTRIBUTING.md` 使用 `npm run test:e2e` 验证隔离 Gateway 和模拟模型。跨组件联调另查 `docs/interaction-acceptance.md`。

## 验证宿主兼容性

- 对照 `package.json` 的 `devDependencies.openclaw`、`peerDependencies.openclaw`、`openclaw.compat.pluginApi` 和 `openclaw.build.openclawVersion`。比较锁文件、`node_modules/openclaw/package.json` 与实际 Gateway，版本不一致时按[版本核对方法](compatibility.md)处理。
- 从仓库根运行 `npm run typecheck`，让项目自身的 TypeScript 对照本地 SDK 检查真实注册入口和回调。`npm run verify` 还会构建并运行单元测试，构建会替换 `dist/`。区分编译通过、模拟调用和宿主集成结果。
- 涉及交互偏好协议时按 `CONTRIBUTING.md` 对照 `docs/protocols/interaction-preferences/v1/` 完整快照，在本仓库执行 `node docs/protocols/interaction-preferences/v1/examples/verify.mjs`。各仓库必须能独立验证，不能导入相邻项目的私有实现。
