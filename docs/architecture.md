# Her 如何维护时间线

[文档首页](README.md) · [数据读取](timeline-consumption-protocol.md) · [模型与程序的分工](timeline-llm-runtime-boundary.md) · [协作接口](tri-component-contract-v2.md)

Her 记录 Agent 此刻的活动、跨时段事件和已经发生的场景。用户希望怎样被回应、人物长期是什么样、此刻在做什么，各有自己的数据来源。单独安装 Her 就能读写时间线，问候默认关闭。

## 一次对话怎样经过 Her

```mermaid
flowchart TD
  U["用户消息"] --> P{"需要场景细节吗"}
  P -->|普通任务和寒暄| S["简短背景指引"]
  P -->|时间、场景或外观| C["当前场景与近期记录"]
  S --> A["Agent 处理本轮请求"]
  C --> A
  A -->|需要查询或明确切换| T["时间线工具"]
  T -->|产生写入候选| V["校验候选事件"]
  A -->|符合提取条件的回复| X["后台提取候选"]
  X --> V
  V -->|确认写入| E[("时间线")]
  E -->|供后续回合读取| C
```

1. **回答前。** `before_prompt_build` 先确定 Agent、工作区、时间和档案。普通任务只附系统指引，有活跃场景时可带简短背景。需要时间、场景、穿着或切换时才补充详细记录。默认近期窗口为 72 小时。
2. **需要工具时。** `timeline_resolve` 可以只读已有记录，也可按模式补全场景。`timeline_transition` 处理明确的状态变化。二者都通过宿主注册输入和输出结构。读取场景不一定会写入。
3. **回答后。** `agent_end` 在成功轮次检查是否需要提取。无正文、纯控制回复、已用时间线工具、采访与建档轮次均跳过。其余按分区和会话排队，钩子等待本轮状态操作完成。失败日志记录类别，不转录对话或原始提供方响应。
4. **继续下一轮。** `/timeline` 直接读存储。新工作区为空也有合法结果。过去的场景只在相关问题中使用，不能当作用户本人的经历。

## 插件怎样独立工作和联动

```mermaid
flowchart LR
  W["用户、问卷或其他提供方"] --> U["USER.md 的 v1 区块"]
  U -->|本人私聊使用五项| Z["庄颜"]
  U -->|通过授权和目标核验后读取三项| G["Her 问候"]
  O["宿主任务与联系状态"] --> G
  G -->|提示与回执| O
  Z -->|稳定档案和建档事件| H["Her 时间线"]
  H -->|已提交的长期变化| Z
  H -->|只读场景| V["视觉工具等消费者"]
```

| 数据路径 | 独立使用 | 联动时增加的能力 |
| --- | --- | --- |
| [接收偏好 v1](protocols/interaction-preferences/v1/guide.zh-CN.md) | 只用一项也可以，第三方可自行读写 | 庄颜写五项并用于本人私聊。Her 只在问候中消费亲近、外显、情绪上限 |
| [稳定人物档案](PERSONA_PROFILE.md) | 没有档案时仍能使用时间线 | 优先解析结构化人物事实，减少重复提取 |
| [建档和演化](tri-component-contract-v2.md) | 没有订阅方也能完成场景切换 | 一次建档可生成首个场景。已确认的长期变化可由庄颜校验后写回受管档案 |
| [问候](proactive-greeting.md) | 管理员启用已有任务，Her 核验唯一目标和联系状态 | 只调整允许范围内的门槛与措辞。问卷不授予联系权限 |

`after_tool_call` 监听三个工具。`persona_interview_advance` 只标识采访轮。`persona_commit_initialization` 与 `persona_rebuild_managed_profile` 还可能提供建档事件。为覆盖嵌套调用，插件暂存至多 512 个运行 ID，`agent_end` 消费后即移除。正常的后续会话继续提取。

### 问候独立于聊天

`message_received` 记录可信私聊、暂停与拒收。`heartbeat_prompt_contribution` 先验证 Agent、工作区、任务、目标和联系状态，再读偏好、活动及作息。检查通过时保存待发预留，宿主负责投递，`message_sent` 核对结果。关闭或非目标 Agent 时不贡献提示。已进入检查但不合格时要求 `NO_REPLY`。具体条件见[问候排障](proactive-greeting.md#为什么没有收到问候)。

## 运行配置

以下键位于 `plugins.entries.stella-timeline-plugin.config`。完整类型和范围见[插件清单](../openclaw.plugin.json)，宿主权限见[安装说明](install.md#setup-会改什么)。

| 键 | 默认值 | 行为 |
| --- | --- | --- |
| `enablePromptTimelineContext` | `true` | 开关对话前的场景提示 |
| `promptTimelineLookbackHours` | `72` | 近期记录的回看小时数。它不决定数据保留时间 |
| `promptTimelineMacroThresholdMinutes` | `120` | 无父事件且时长严格超过此分钟数，视为持续事件 |
| `enableAsyncExtraction` | `true` | 允许符合条件的回复在结束后提取场景 |
| `llmTimeoutMs` | `45000` | 内部模型调用超时。后台提取另有上限 |
| `enableTrace`、`traceLogPath` | `true`、未指定 | 两项同时配置才写跟踪文件。工具返回的跟踪字段另由调用路径决定 |
| `proactiveGreeting.enabled` | `false` | 启用前需[核对宿主任务和联系人](proactive-greeting.md#配置和确认目标) |
| `legacyEngagementRoot` | 未指定 | v2 同意记录在工作区内的相对目录。升级时由 setup 保留旧位置 |

## 存储和并发

OpenClaw 的 `openKeyedStoreV2({ retention: 'retained' })` 保存运行状态。分区取自规范化 agent ID 和工作区绝对路径的 SHA-256 摘要。工具、命令、记忆扩展及 Hook 共用这套归属解析。多个 agent 共用工作区时仍各自隔离。多代理环境中缺少归属或会话与 agent 冲突时拒绝读取，避免回落到其他人的记录。

| Namespace | 键 | 用途 |
|---|---|---|
| `timeline-events-v3` | `<scope>:evt:<isoUtc>:<id>`、`<scope>:id:<id>`、`<scope>:revision` | 事件、ID 索引、提交版本 |
| `timeline-engagement-v3` | `engagement:<scope>` | 使用 `observe` 和 `compareAndApply` 迁移同意状态、预留发送及确认回执 |
| `timeline-persona-cache-v3` | `<scope>:legacy:<sourceHash>:…` | 按来源内容、契约、抽取器和校验器版本复用通过校验的人设 |

时间范围查询使用 `entriesInKeyRange` 每页最多 64 条，下一页排除上一页的最后一个键。活跃态默认回溯 7 天，近期摘要最多 200 条。历史关键词检索限最近 4096 条，评分保留前 15 条。按 ID 查找直接读索引和事件。范围读取失败会向上报告，禁止回退到 `entries()`。

`TimelineEventStore.commitScene` 在事务前读取版本并计算去重、截断与插入。状态工作线程中的 `timeline-operation-api.ts` 在同一事务检查版本，写入事件、索引与新版本。仅在确认版本冲突时重新计算，最多尝试 16 次。后台补录遇到后续同类事件时，补录区间止于后续事件的起点。并发写入的更新场景保留原有开始时间。

`timeline_active` 只登记会话扩展。宿主支持时，`registerMemoryPromptSupplement` 附加使用指引，`registerMemoryCorpusSupplement` 提供搜索和 `timeline/<event_id>` 读取。它们不占用独占记忆槽，也不要求写每日日志。升级前按[迁移说明](proactive-greeting.md#旧版同意状态)保存旧数据。

## 维护者代码索引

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
