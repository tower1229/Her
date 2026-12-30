# 庄颜、Her 与 Stella 联合验收

[文档首页](README.md) · [单仓测试](testing-guide.md) · [公开协议](protocols/interaction-preferences/v1/README.md) · [实装复验摘要](#最近一次实装复验)

三个插件都能独立运行。联调只交换已经审查的 npm 包和合成数据，不依赖对方源码。以下程序检查不创建或启用真实任务，不向联系人发送消息。真实模型推理单独安排。

## 第一步　准备测试材料

1. 在两个源码仓库分别用锁定的 OpenClaw `2026.12.21` 执行 `npm run verify` 和 `npm pack --offline --ignore-scripts`。将候选包放到独立的测试目录。探针会运行安装包中的代码，只使用可信来源。
2. 庄颜仓库执行 `node scripts/integration/export_interaction_fixture.mjs <new-file.json>`，导出合成问卷、草稿模板和标准偏好区块。不要传真实用户文件。
3. 如需回退演练，另备两份接收偏好协议接入前的旧包。用新版庄颜重新导出测试材料，其中的固定草稿仅供没有抽样字段的旧问卷使用。新版问卷仍须返回锁定的抽样结果。相同版本的候选包与旧包用不同目录存放，并记录 SHA-256。

## 第二步　先跑两个当前包

在 Her 源码根目录运行。将示例里的绝对路径替换为实际文件。

```sh
node scripts/interaction/run.mjs --persona /artifacts/new/persona-skill-2.0.0.tgz --timeline /artifacts/new/stella-timeline-plugin-3.0.0.tgz --fixture /artifacts/fixture.json --gateway
```

| 选项 | 增加的检查 |
| --- | --- |
| 只传 `--persona`、`--timeline`、`--fixture` | 临时目录离线安装、单装与双装、两种加载顺序、实际注册的钩子和工具、模拟回执 |
| `--gateway` | 额外启动隔离 Gateway、回环模型和临时配对客户端。对庄颜单装与两种双装顺序检查真实对话请求 |
| `--selfie <file.tgz>` | 在独立工作区加载同版城市表和 Stella-Selfie 原生插件包，检查建档、旅行、换装、迁居、连拍及原生图片参数 |
| `--observation-only` | 配合 `--gateway --selfie <file.tgz>`，只复验两种加载顺序的当下观察与取景 |
| `--photo-only` | 同样需要网关和相机包，运行全部相机会话组。两个范围选项不能同时使用 |
| `--old-persona <file> --old-timeline <file>` | 两个参数同时传，演练新旧混装与分别移除另一方，核对用户数据保留 |
| `--samples <new-file.json>` | 导出 132 条合成输入到尚不存在的文件。默认不保存。此选项不执行模型推理 |

每组使用独立状态和工作区。网关组在隔离目录运行 `openclaw plugins install <本地包> --accept-capabilities --force`。程序报告请求与实际注册顺序、网关是否运行、各组结果及回退状态。全量运行末尾应看到 `equalContributions: true`、`samples: 132`。选择相机子集时以对应的 `passed` 记录为准。失败退出码非零，子进程退出后清理临时目录。

### 三件套联合验收

在 Stella-Selfie 仓库执行 `npm run build` 和 `npm pack --offline --ignore-scripts`，将 tarball 的绝对路径作为 `--selfie` 参数加到上面的 Her 命令。三份候选包用各自的构建结果。合成数据覆盖跳过、一道和两道相处题。完整的旧数据用于检查读取兼容性。

以下命令在本机离线安装三个可信候选包，启动隔离网关并使用模拟文本和图片服务。探针结束时清理临时安装目录。

```sh
node scripts/interaction/run.mjs --persona /artifacts/new/persona-skill-2.0.0.tgz --timeline /artifacts/new/stella-timeline-plugin-3.0.0.tgz --selfie /artifacts/new/stella-selfie-3.0.0.tgz --fixture /artifacts/fixture.json --gateway
```

当下观察探针（`scripts/interaction/observe-gateway.mjs`）在两种加载顺序下先用空时间线请求自拍，再追问和连拍。过期后先问再拍，同轮问拍再检查只生成一次日常候选。比较事件 ID、图片请求和时间线，核对缺头像、镜面未知、历史空结果、创作、图片失败、健身房入夜和上一张回看。回看过期照片不能推进回家行程或恢复旧事件。

同时加 `--gateway` 才会启用完整的会话检查。程序分别验证联动、反序加载、独立相机、逐步旅行与隔天直接取景。回环聊天和图片提供方记录参数。核对上海出发和到店、试穿和归还、同一轮回图、刷新后原图标识、镜子不足、历史歧义、生成失败及零脚本调用。西雅图至京都使用只限子进程的测试时钟。合成图片只验证交付，真实模型效果另测。

**命令访谈。** 用新版庄颜和 Her 在清醒时段、没有活动现场时发送 `/persona init`，在同一会话追问当下和索图。确认没有新增现场、观察模型请求或图片请求。取消访谈后再问，正常补全当下。两个加载顺序都要验证。庄颜核实工作区与会话后，用进程内的 `openclaw.ecosystem.persona-interview-runs.v1` 标记当轮运行 ID，在本轮结束时清除。Her 不读取访谈存储。

两边的 `before_prompt_build` 钩子都要能执行。观察探针使用全新宿主状态，未继承安装器的授权记录，因此在隔离配置中明确设置两边的 `hooks.allowConversationAccess` 和 `hooks.allowPromptModification`。如果宿主禁止庄颜接收对话，命令仍可能显示问卷，但无法据此确认后续轮次已隔离。普通私聊的默认安装测试仍单独验证安装器生成的权限。

## 第三步　分别核对行为

- **普通私聊。** 先用安装器生成的庄颜条目，不设置设备 ID 或最终请求权限。规则只加到当前消息旁。核对本人主会话、手改 USER、非法版本与恢复、群聊和另一个 Agent。历史轮可能保留其旧片段。
- **兼容路径。** 正序双装另测已有 `hooks.allowModelRequest` 时只把偏好写入本轮系统指令。保留会话重启回默认路径，再单独关闭 `config.enableInteractionPreferences`。确认两处都不新增规则，授权提示和时间线继续工作。Her 无需最终请求权限。
- **问候。** 合成私聊、模拟回执和固定时钟覆盖无档案、手写偏好、即时修改、重复检查、失败回执、暂停跨重启和次日恢复。用[上海时间算例](proactive-greeting.md#问候要等多久)复核门槛。它不能证明真实账号已配置成功。
- **长期变化。** 核对建档去重、采访不提取、迁居和不同加载顺序。独立副本模拟写入失败并检查错误。生产回退前关闭问候，保留拒收与暂停。旧版不能识别有效暂停时继续保持关闭。

## 可选的模型测试

**先区分两种输入。** `--gateway` 核对默认路径的真实请求。`--samples` 则由独立钩子探针构造，临时启用庄颜最终请求路径并模拟 Gemini 系统指令结构，用于历史对照。该导出不能直接复现下方默认路径的实装输入。随机素材和场景 ID 也可能随运行变化。对照两端必须使用相同人物、场景和历史，复核时固定同一个导出文件。

模型推理独立于上述离线验收，需确认费用和发送范围。逐条将 `prompt` 作为 UTF-8 标准输入交给 `openclaw infer model run --gateway --agent main --model <provider/model> --prompt-stdin --thinking off --json`，每次新建一次推理。核对返回的 `transport`、`provider`、`model` 和 `outputs[].text`。不要记录账号、凭据、用户目录或整份网关响应。

| 样本 | 评定方式 |
| --- | --- |
| 100 条 A/B 回复 | 5 个维度 × 5 个情境 × 2 种安装方式 × 2 个取值。按 `mode`、`kind`、`index` 配对。两名评审分别打乱组序与左右位置，分歧复核 |
| 四项方向 | 外显、节奏、亲近和首要需求总计至少 36/40，每项至少 8/10，单装、双装各至少 17/20。无法区分计未命中 |
| 情绪上限 | 低刺激 10/10 平静且明确。高耐受组可以同样平静 |
| 10 条任务、5 条多轮、5 条边界 | 分别检查直接处理、继续推进和遵守当前指令。用户要求逐字回复时单独记严格格式 |
| 12 条问候 | Her 单装、双装各 6 条。只取回文本，逐条检查简短、低压力、无追发，以及保留空间时不提问 |

任何未授权联系、用户混用或偏好覆盖授权都须单独处置，不能用总分抵消。

## 最近一次实装复验

以下为 2026-12-27 的历史结果。宿主为 OpenClaw `2026.12.21`。当时安装的 Her 包 SHA-256 为 `057b558c6122deee5375bb3ffcea4af7ec7dcad9896552b54582427f3e74340f`。文档更新后重新打出的包会有不同的摘要。

- 程序联动覆盖 243 种输入、27 套问候规则、两种加载顺序和 25 次回环对话。无引号短回执可能漏判暂停的问题在当轮已修复并回归。
- 默认路径的钩子输出与固定合成上下文拼成 132 条单次推理。Gemini 四项 40/40，低刺激 10/10，问候 12/12。逐字边界 4/5，编号 124 多出一个句号。Qwen 同批四项 18/40、问候 6/12，未达门槛。
- 完整五轮 Agent 流程另用本地 Qwen 测试。没有向真实联系人投递。程序验收、生成质量和渠道送达各有独立结论。

完整脱敏记录见[庄颜源码仓库](https://github.com/tower1229/Zhuang-Yan)中的 `reports/interaction-preferences-v1/local-2026-12-27.md`，原定门槛见 `plans/interaction-preferences-v1/acceptance.md`。
