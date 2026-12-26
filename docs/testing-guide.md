# Her v3.0 测试体系与验收指南

> 适用：`stella-timeline-plugin` v3.0（OpenClaw `>=2026.12.21`，CI 使用 Node `24.24.0`）

---

## 1. 四层自动化测试体系

| 层级 | 命令 | 覆盖范围 |
|---|---|---|
| **L1 领域纯逻辑单测** | `npm run test:unit` | 世界节律、节假日、南北半球季节、凌晨高耗能拦截、自定义 `world_rhythm_constraints`、外观继承与换装触发、场景多样性、宏观事件防递归、消费视图构建、对话粘性、主动问候判定 |
| **L2 存储与运行时契约测试** | `npm run test:unit` | `TimelineEventStore`（`openKeyedStoreV2` 范围查询/未来事件防御/7 天宏观回溯/秒级截断/去重）、`EngagementStateStore` CAS 并发、`LlmJsonClient`（禁止 `model` 覆盖 + direct/isolated 回退）、`background_extractor`、`openclaw_plugin_runtime`（零 LLM 热路径 + `KeyedAsyncQueue` 串行） |
| **L3 三方联动与 CLI 集成测试** | `npm run test:unit` | `Stella-Selfie` `result.consumption.{query,fact,scene,selfie_ready}` 契约、`Zhuang-Yan v2.0` `after_tool_call_v2` 发射契约与 `PERSONA_PROFILE.md` 热更新加载、`setup` / `doctor` 零遗留文件验证 |
| **L4 真实 OpenClaw `2026.12.21` 宿主 Smoke + Gateway E2E** | `npm run test:smoke` / `npm run test:e2e` | 真实 `npm pack` 发布包加载、6 个 typed hooks、`openKeyedStoreV2` 重载持久化、权限门禁、隔离 Gateway + Mock Provider 全链路（`agent_end` 异步沉淀 → `Stella-Selfie` 零 LLM 锚点 → `before_prompt_build` 零工具直答 → 显式零 LLM 状态迁移 → 零 `memory/` 与 `HEARTBEAT.md` 写入） |

开发环境使用 Node `24.24.0`。当前 OpenClaw 宿主声明 `>=24.16.0 <25 || >=26.1.0`。`test:smoke` 和 `test:e2e` 只打包已构建的 `dist/`，修改源码后先运行 `verify`。CI 在 UTC 和 `Asia/Shanghai` 分别运行全部 Jest 测试。

```bash
npm ci --ignore-scripts
npm ls --all
npm run verify      # 依赖接口校验、tsc 类型检查、构建和 L1/L2/L3 Jest 测试
npm run test:smoke  # L4 发布包真实 OpenClaw 2026.12.21 加载/持久化/权限门禁
npm run test:e2e    # 包含 test:smoke 以及真实隔离 Gateway 和本机模拟模型
```

---

实包检查先在临时目录离线安装 tarball，再通过 `npm exec` 启动 `package.json#bin` 声明的两个命令，验证配置内容、成功和失败的退出码、文档链接、宿主重载、代理隔离以及并发替换。Gateway 只绑定本机回环地址，使用临时状态、随机令牌和模拟模型。测试按 `runId` 等待终态，子进程退出后清理临时目录。自动化启用与回读由假 CLI 验证，不触发真实调度或私聊。

### 交付验收与依赖复核

仓库测试分层与 `oss-release-review` 的 L3 整仓验收是两个独立维度。使用技能 V2 时，在有 `master` 基准的源码仓库中先执行静态检查。`OSS_SKILL` 指向本地技能目录，`EVIDENCE` 指向仓库外的审查记录。根据 `quality.template` 核对六个维度、目录覆盖、每条警告和未解决问题，保留对应的 `reviewId`。代码、范围或暂存状态变化后重新审查。

```bash
node "$OSS_SKILL/scripts/audit.mjs" --mode audit-only --scope repository --base master --all-files --profile scripts/oss-release-review.json --json
node "$OSS_SKILL/scripts/audit.mjs" --mode gate-and-fix --scope repository --base master --all-files --profile scripts/oss-release-review.json --with-custom --evidence "$EVIDENCE" --json
```

验收分别核实 `delivery.verdict` 和 `quality.verdict`。确认双时区实际测试数量、真实安装、Gateway 终态和生产审计。`STATIC_ONLY` 不能替代动态验收。真实宿主探针需要本机回环和插件链接权限，Windows 下同时检查目录链接不会成为同步目标。

```bash
npm outdated
npm audit --omit=dev
npm audit
```

生产审计只覆盖发布依赖。完整审计另含测试宿主和工具链，两个结果都应保留。审计及版本查询需要访问 npm registry。插件包不携带 `node_modules`，用户安装的 OpenClaw 仍需独立维护。

- `tsc` 负责严格类型检查，`scripts/jest-transform.cjs` 用 esbuild 转译测试并保留源码位置。移除对 TypeScript 7 没有兼容声明的 `ts-jest`。
- `package.json#overrides` 按父包和版本限定。`test:deps` 从 OpenClaw 和 Jest 各自的加载路径验证 HTML、XML、文件匹配和 npm CLI。升级父包时复查覆盖项，原生依赖满足要求后移除覆盖再跑 `verify` 和 `test:e2e`。
- 2026-12-26 复核时，OpenClaw `2026.12.21` 的开发依赖 npm `12.2.3` 仍捆绑有告警的 `tar`、`promzard`、`glob`、`minimatch` 与 `postcss-selector-parser`。保留完整审计告警。只对本地构建的 tarball 做离线安装，禁用安装脚本，避免导入不可信归档。宿主的 `gaxios → node-fetch → fetch-blob` 链还会出现 `node-domexception` 弃用提示。跟进上游版本时，确认 `npm ls --all`、双时区测试与宿主探针仍通过。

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
| `src/engagement/legacy_migration.test.ts` | v2 拒收、多人冲突、限频、自定义目录、备份与修复、重复迁移和代理隔离 |
| `src/integration/cli_setup_doctor.test.ts` | `setup` / `doctor` 零 `HEARTBEAT.md`/`AGENTS.md`/`SOUL.md`/`memory/` 写入、现有 Automations 任务的归属和目标、启用与回读、旧配置迁移与遗留项诊断 |
| `src/integration/manifest_contract.test.ts` | `package.json`、`openclaw.plugin.json`、`plugin_metadata.ts`、`SKILL.md` 与 `setup` 配置白名单一致性守卫 |
| `src/tools/timeline_boundaries.test.ts` | 非法字段、调用计数、错误降级、跨时区归日、候选范围和写入确认 |
| `src/integration/cli_config_paths.test.ts` | 命名配置优先级、嵌套配置类型、冲突和敏感数据保护 |
| `src/integration/sync_local_openclaw.test.ts` | 路径与归属、清单内更新、备份和配置冲突回滚 |
| `src/integration/release_scripts.test.ts` | 离线模拟节假日响应、迟发错误、临时归档与发布参数预检 |
| `scripts/run-openclaw-smoke.mjs` | 真实 `OpenClaw 2026.12.21` 发布包加载、重载持久化、权限门禁与 Gateway 全链路 E2E |
