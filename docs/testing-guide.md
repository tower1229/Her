# Her 测试与验收

[文档首页](README.md) · [接收偏好接入指南](protocols/interaction-preferences/v1/guide.zh-CN.md) · [三插件联调](interaction-acceptance.md)

## 选择验证范围

在 Her 源码根目录运行。CI 使用 Node.js `24.24.0` 和 OpenClaw `2026.12.21`。首次检出先执行 `npm ci --ignore-scripts` 和 `npm ls --all`。

| 需要确认 | 运行 | 通过意味着什么 |
| --- | --- | --- |
| 协议副本是否完整 | `node docs/protocols/interaction-preferences/v1/examples/verify.mjs` | 文件摘要、JSON 样例和规范列表往返一致 |
| 时间线、问候及命令行为 | `npm run verify` | 依赖接口、类型、构建与 Jest 测试通过 |
| 安装包能否加载 | `npm run test:smoke` | 本地包安装、命令、权限、持久化和宿主重载通过 |
| OpenClaw 能否实际对话 | `npm run test:e2e` | 包含 smoke，另验证隔离网关与模拟模型的对话 |
| 两个独立插件能否联动 | [按步骤传入两个本地包](interaction-acceptance.md) | 验证单装、加载顺序与可选回退，不要求另一个项目的源码 |

`test:smoke` 和 `test:e2e` 复用已构建的 `dist/`。修改源码后先运行 `npm run verify`。涉及日期或调度时，按 CI 在 UTC 和 `Asia/Shanghai` 分别执行 `npm run test:unit`。

实包检查在临时目录离线安装，调用包声明的两个命令，验证退出码、配置、链接和状态。网关只绑定本机回环地址，使用临时状态、随机令牌和模拟模型。测试等到请求结束、子进程退出后清理目录。自动化启用及回读由模拟 CLI 验证，不触发真实调度或私聊。

## 单独验证接收偏好

Her 读取 [Interaction Preferences 1.0.0](protocols/interaction-preferences/v1/README.md) 的 OpenClaw 绑定。单测直接读取随包分发的[用例文件](protocols/interaction-preferences/v1/conformance/cases.json)。16 个 Markdown 用例检查解析，6 个工作区用例检查回退和访问限制。其余 9 个 JSON 用例供通用适配器使用，Her 自身不从 JSON 文件读取偏好。

```sh
npm run test:unit -- src/engagement src/runtime/heartbeat_route.test.ts src/runtime/openclaw_plugin_runtime.test.ts
```

| 主题 | 应检查的结果 |
| --- | --- |
| 读取与优先级 | 无档案、旧 PROFILE、27 个组合、缺项、未知版本、伪区块、原子替换。普通聊天和关闭问候时不为问候读偏好，CAS 重试不重复读 |
| 时机和边界 | 最低 4 小时、间隔、两次未答惩罚。比较门槛前后各 1 秒及恰好达标。覆盖带回执的中文暂停、跨午夜、夏令时、乱序、重启、永久拒收及在途回执 |
| 身份与隔离 | 工作区、渠道、账户和私聊目标。无明确地址时用测试 CLI 核实所有者任务，变更投递配置后拒绝预留 |
| 人格和时间线 | 建档重复事件、未知工具、采访轮跳过后台提取、普通聊天继续提取。合成标记不进入额外提示 |

OpenClaw `2026.12.21` 的自动任务通常不提供最终私聊地址。实包探针直接调用注册的 Hook，隔离网关覆盖实际普通对话。两者都不能证明真实用户已收到消息。上线前另按[问候指南](proactive-greeting.md)检查。

## 更新协议快照

[庄颜](https://github.com/tower1229/Zhuang-Yan) 维护 `docs/protocols/interaction-preferences/v1/`。Her 将同一目录作为 MIT-0 离线快照。单仓构建、单测和运行不会访问庄颜。升级时先核对来源、版本和变更说明，再整体替换快照。核对 [SHA256SUMS.txt](protocols/interaction-preferences/v1/SHA256SUMS.txt) 和两仓固定的摘要，运行离线示例、两端单测和双包联调。避免单独修改快照中的某一页。

## 交付验收与依赖复核

使用 `oss-release-review` V2 做整仓验收时，在有 `master` 基准的源码仓库中先执行静态检查。`OSS_SKILL` 指向本地技能目录，`EVIDENCE` 指向仓库外的审查记录。根据 `quality.template` 核对六个维度、目录覆盖、每条警告和未解决问题，保留对应的 `reviewId`。代码、范围或暂存状态变化后重新审查。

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

## 按测试文件定位

先选要验证的功能。在仓库根目录用 `npm run test:unit -- <文件路径>` 单独运行对应测试。只有最后一项实包检查需要另用 `npm run test:smoke` 或 `npm run test:e2e`。

### 场景读写与存储

| 测试文件 | 覆盖验收项 |
|---|---|
| `src/core/world_rhythm.test.ts` | 深夜睡眠/健身/逛街拦截、用餐窗、工作日/周末/节假日、南北半球季节翻转、自定义作息 |
| `src/runtime/current_scene.test.ts`、`src/core/observation_intent.test.ts` | 本人当下问题、首句自拍、有效期、取消和超时、并发观察、重建及转场 |
| `src/runtime/scene_provider_bridge.test.ts` | v1 和 v2 共享单次调用凭证。拒绝错配与重放，v1 不能补写 |
| `src/tools/life_scene.test.ts`、`src/core/world_rhythm.test.ts` | 活动换装、冬季出门、试穿归还、南北半球与当地时间。分别设置 `TZ=UTC` 和 `TZ=Asia/Shanghai` 运行 `npm run test:unit` |
| `src/core/consumption_view.test.ts` | `Stella-Selfie` `selfie_ready` 与持久化视觉字段（光线/构图/道具/宏观阶段）、空窗遗忘语义 |
| `src/core/event_guard_and_prompt.test.ts` | 宏观事件防递归、场景多样性、静态/动态 Prompt 注入（`[TIMELINE_ACTIVE_SCENE]`）、对话粘性 |
| `src/storage/timeline_event_store.test.ts` | `openKeyedStoreV2` 范围查询、未来事件防御、7 天跨日宏观回溯、秒级截断与去重 |
| `src/tools/timeline_resolve.test.ts` | `INVALID_INPUT`、当前场景直接命中、`read_only_fast` 不调用模型、检索 60 天前的记录、`read_only` 禁写、细化持续事件和错误降级 |
| `src/tools/timeline_transition.test.ts` | 结构化零 LLM 迁移、连续多次切换、宏观微任务插入、自然语言 `directive` 规划与拒绝、`Zhuang-Yan` `relocation` 闭环 |
| `src/tools/timeline_boundaries.test.ts` | 非法字段、调用计数、错误降级、跨时区归日、候选范围和写入确认 |

### 宿主、模型与联动

| 测试文件 | 覆盖验收项 |
| --- | --- |
| `src/runtime/llm_json_client.test.ts` | 禁止 `model` 覆盖、direct `responseFormat` 透传、isolated `outputSchema` 回退 |
| `src/runtime/background_extractor.test.ts` | 跳过采访和初始化轮，`agent_end` 隐式事实与视觉细节提取、重复幂等过滤、节律 Guard 拦截 |
| `src/runtime/openclaw_plugin_runtime.test.ts` | 全量扩展点注册（2 工具 + 6 typed hooks + 记忆扩展 + `/timeline`）、`before_prompt_build` 不调用模型、按意图补充场景、`agent_end` 同会话串行队列、钩子间的 `workspaceDir` 规范化 |
| `src/runtime/persona_lifecycle_hook.test.ts` | `Zhuang-Yan` `persona_lifecycle_v2` `after_tool_call` 建档/重建冷启动首条时间线初始化、旧事件截断与异常安全跳过 |
| `src/persona/persona_effect_exchange.test.ts` | `Zhuang-Yan v2.0` `after_tool_call_v2` 6 域封闭 Patch 规范化（含 8 键作息窗校验）、确定性 `sha256` 摘要与载荷封装 |

### 问候与同意

| 测试文件 | 覆盖验收项 |
| --- | --- |
| `src/engagement/*.test.ts` | 并发写入、频率、未答惩罚、活动时段、睡眠和洗澡避让、拒收与恢复、唯一联系人、在途回执和超时恢复 |
| `src/engagement/legacy_migration.test.ts` | v2 拒收、多人冲突、限频、自定义目录、备份与修复、重复迁移和代理隔离 |
| `src/engagement/interaction_preferences.test.ts` | 公开用例、文件边界和旧版回退 |
| `src/engagement/greeting_preferences.test.ts` | 亲近倍率、语气、暂停、乱序和重启 |
| `src/runtime/heartbeat_route.test.ts` | 直接目标与无地址的所有者任务 |

### 命令、示例与安装包

| 测试文件 | 覆盖验收项 |
| --- | --- |
| `src/integration/cli_setup_doctor.test.ts` | `setup` 和 `doctor` 保留工作区指令和记忆、现有 Automations 任务的归属和目标、启用与回读、旧配置迁移与遗留项诊断 |
| `src/integration/manifest_contract.test.ts` | `package.json`、`openclaw.plugin.json`、`plugin_metadata.ts`、`SKILL.md` 与 `setup` 配置白名单一致性守卫 |
| `src/integration/cli_config_paths.test.ts` | 命名配置优先级、嵌套配置类型、冲突和敏感数据保护 |
| `src/integration/sync_local_openclaw.test.ts` | 路径与归属、清单内更新、备份和配置冲突回滚 |
| `src/integration/release_scripts.test.ts` | 离线模拟节假日响应、迟发错误、临时归档与发布参数预检 |
| `src/integration/documentation.test.ts` | 协议快照、README 偏好、档案解析、[散步读写](timeline-consumption-protocol.md#用一次散步验证读写)、建档事件和补丁摘要 |
| `scripts/run-openclaw-smoke.mjs` | 真实 `OpenClaw 2026.12.21` 发布包加载、重载持久化、权限门禁与 Gateway 全链路 E2E |
