# 主动问候

[文档首页](README.md) · [配置和确认目标](#配置和确认目标) · [偏好](#公开接收偏好) · [暂停](#今天不主动联系) · [排障](#为什么没有收到问候) · [从 v2 升级](#旧版同意状态)

**新安装默认关闭。** Her 通过 `heartbeat_prompt_contribution` 向已有的 OpenClaw 自动化任务提供指引。宿主负责调度与投递。选择“更主动”只会调整已获准的问候。

| 你想做什么 | 最短路径 |
| --- | --- |
| 只用时间线 | 完成[普通安装](install.md)即可，无需配置问候或安装庄颜 |
| 让问候更克制 | 在 `USER.md` 中设置 `reserved` 或降低情绪上限 |
| 今天不想被打扰 | 在本人私聊说“今天别主动联系我”。仍然可以主动找 Agent 聊天 |
| 长期停止 | 本人明确说“不要主动联系我”。管理员也可关闭 `proactiveGreeting.enabled` |

## 配置和确认目标

### 第一步　检查现有任务

取得用户同意，备份配置与状态，完成[普通 setup](install.md#setup-会改什么)。升级时先核对[旧版拒收记录](#旧版同意状态)。如有退役的 `heartbeat` 配置，检查 [OpenClaw 迁移说明](https://docs.openclaw.ai/gateway/heartbeat)，在备份后使用 `openclaw doctor --fix` 并核对结果。

```sh
openclaw automations list --all
openclaw automations show <job-id>
```

核实任务由宿主初始化或从旧监控迁移而来。核对 Agent、会话、提示、频率和所有者私聊。把普通任务改名为 `Proactive check` 不会让它获得宿主的问候钩子，公开任务列表也不能证明内部登记。

- 调度器须可用。任务必须属于该 Agent，`payload.kind` 为 `agentTurn`，`delivery.mode` 为 `announce`，`delivery.target` 为 `owner`。
- 不能指定额外频道、账户、收件人、线程或结果转发目标。`directPolicy` 若已设置，必须为 `allow`。确认 [私聊身份](#身份与投递)可以唯一核验。
- 若没有可核实的任务，保持关闭。插件不创建任务，不恢复已删任务，也不更改调度或收件人。

### 第二步　启用并回读

下面的 setup **会启用所选任务**。把示例目录、`main` 和 `<job-id>` 换成已核验的值。在源码根目录运行，或使用相同版本的[已发布命令](install.md#安装市场版本)。

```sh
node bin/openclaw-timeline-setup.mjs --workspace "$HOME/.openclaw/workspace" --enable-proactive-greeting --agent main --automation-id <job-id>
node bin/openclaw-timeline-doctor.mjs --workspace "$HOME/.openclaw/workspace" --agent main --automation-id <job-id>
```

未指定 ID 时只匹配唯一的 `Proactive check (<agent-id>)` 或 `Proactive check`。重命名或迁移的任务两次都应传 ID。多 Agent 配置必须选择一个 `proactiveGreeting.agentId`。如使用非默认配置，两条命令都传 `--openclaw-config <path>` 或使用 `OPENCLAW_CONFIG_PATH`。CLI 不在 PATH 时可将 `OPENCLAW_CLI_PATH` 指向可信的绝对可执行路径或 `openclaw.mjs`。

### 第三步　区分配置、资格和送达

`doctor` 只读检查配置与任务，不能证明已经送达。若 setup 已启用任务但保存配置失败，先重新核对任务和配置，再决定是否重试。实际执行以 [OpenClaw 运行历史](https://docs.openclaw.ai/cli/cron)和匹配的发送回执为准。

关闭 Her 的问候只需将 `plugins.entries.stella-timeline-plugin.config.proactiveGreeting.enabled` 设为 `false`。若还要停止整个任务，先确认其余职责，再用 `openclaw automations disable <job-id>`。

## 公开接收偏好

在目标 Agent 的 `USER.md` 找到以下顶层列表。已有时只更新相应字段，不再添加同名标题。由用户手写、庄颜或第三方工具提供都可以。

```markdown
- Support reception mode:
  - expressiveness: high
  - closeness_preference: reserved
  - emotional_intensity_tolerance: low
```

这个组合会多等一会儿，平静、直接地表达关心，不提问。例如“我正泡茶，想跟你说声，愿你今天也有一会儿能歇一歇。”实际用词取决于已经确认的场景。允许发送时，只生成一条、最多两句，不推断对方的经历或情绪，也不追发。

| 字段 | 可用值与效果 |
|---|---|
| `expressiveness` | `low` 靠具体细节表达，`medium` 自然表达，`high` 直接表达关心 |
| `emotional_intensity_tolerance` | `low` 保持平静，`medium` 允许适度情感，`high` 也允许更有起伏。高耐受不要求热烈 |
| `closeness_preference` | `reserved` 不提问、不邀请，`respectful` 回应可选，`proactive` 最多一次温和邀请。只有该字段参与门槛计算 |
| `pacing`、`first_need_when_distressed` | 不参与问候判定或措辞。Her 不在普通聊天中重复注入偏好 |

### 区块不完整时怎样处理

| 读取结果 | Her 如何处理 |
| --- | --- |
| 只有一项合法的 `closeness_preference` | 直接用这一项。缺少其他项不影响它 |
| 已有区块，亲近值缺失、重复或非法 | 按 `respectful` 计算，其他单独有效的字段仍可用 |
| 标题重复、版本重复或不支持 | 整块忽略，采用默认距离与简短、低压力的措辞 |
| 文件或区块确实不存在 | 只此时可取有效 [PROFILE](PERSONA_PROFILE.md) 的旧亲近值，否则按 `respectful`。不从 SOUL 或旧文本提取结果推断授权 |
| 文件不可读、不安全、不是有效 UTF-8 或超过 256 KiB | 跳过这次问候，不沿用缓存或旧档案 |

每次通过身份、拒收和暂停检查后最多读一次，改动在下次合格检查生效。无需重启、变更人物版本或创建 JSON 文件。Her 不把偏好写回档案或时间线，也不为解析它增加模型调用。格式、容错与第三方接入见 [OpenClaw 绑定](protocols/interaction-preferences/v1/openclaw.md)和[中文接入指南](protocols/interaction-preferences/v1/guide.zh-CN.md)。

## 问候要等多久

问候必须**同时满足两段等待时间**。静默从最后一条可信用户消息算起，问候间隔从上次成功问候算起。未答次数达到阈值时，用较长的静默基数替换普通基数。

| 有效亲近值 | 静默倍率 | 间隔倍率 | 默认静默 | 默认间隔 | 两次未答后的静默 |
|---|---|---|---|---|---|
| `reserved` | 1.5 | 1.5 | 10 小时 30 分 | 36 小时 | 108 小时 |
| `respectful` | 1 | 1 | 7 小时 | 24 小时 | 72 小时 |
| `proactive` | 0.75 | 0.85 | 5 小时 15 分 | 20 小时 24 分 | 54 小时 |

在上海时间早上 8 点收到消息，下午 2 点已静默 6 小时。如果其他条件满足且未受惩罚，只有 `proactive` 达到门槛。若早上的消息是“今天别来找我”，三种设置都会保持静默。

### 计算与配置

`proactiveGreeting` 下的设置决定基数。静默门槛取 4 小时与“静默基数 × 静默倍率”中的较大值。间隔门槛为“基础间隔 × 间隔倍率”。各乘一次，门槛按小时保留两位小数，按实际经过的时间比较，恰好达到即可通过该项检查。

| 设置 | 默认值 | 行为 |
|---|---|---|
| `activeHoursStart` / `activeHoursEnd` | 09:00 / 21:30 | 使用插件或宿主的 `userTimezone`，否则优先参考人设时区 |
| `idleThresholdHours` | 7 | 达到静默门槛才允许问候，最低 4 小时 |
| `minHoursBetweenCheckins` | 24 | 两次成功问候之间的基础间隔 |
| `unansweredPenaltyThreshold` / `unansweredPenaltyIdleHours` | 2 / 72 | 未回复次数达到阈值后提高静默门槛 |
| `pendingSendTimeoutMinutes` | 20 | 未收到匹配回执时，下次检查清理过期预留 |

时间窗口包括起点，不含终点。支持跨午夜，例如 `22:00` 到 `07:00`。`24:00` 仅可用于终点。配置时请提供有效的 IANA 时区和正整数门槛。无法核实当地时间、时段或持久化同意状态时，问候会保持静默。v3 记录损坏时保留原记录，先从可信备份恢复，再核对联系人和拒收标记。

## 今天不主动联系

| 本人的私聊消息 | 实际效果 |
| --- | --- |
| “今天别来找我。”或 “Please don't message me today.” | 仅暂停主动问候。已确认时区时，用户当地次日恢复检查 |
| `今天别主动联系我，只回复好的。` 或 `今天别主动联系我。只回复“好的”。` | 回执要求不会取消暂停。暂停生效和模型是否逐字回复要分别验证 |
| “现在帮我看看这段代码。” | 正常回答，保留暂停和长期拒收 |
| “不要主动联系我。” | 长期拒收，到午夜也不解除 |
| “恢复问候。”或 “You can message me.” | 同一可信联系人发来的更新指令可解除限制，下次任务仍需通过其他条件 |

只识别带可靠消息时间和 ID 的本人直接请求。临时暂停忽略引用、转述、提问、否定、过期、乱序和重复消息。不带引号的回执仅支持完整短语，如“好”“好的”“收到”“明白”“明白了”“知道了”或“OK”。

- **已确认用户时区。** 优先用 `proactiveGreeting.userTimezone`，其次用 `agents.defaults.userTimezone`。按消息时间计算下一本地日期的起点，保存 `contact_pause.kind = until` 和 `until_utc`，兼容夏令时。到期只恢复检查，不补发或清除长期拒收。
- **时区不明。** 保存 `until_confirmed`，需要本人明确恢复。人物所在时区或机器时区可以帮助安排活动窗口，不能用来自动解除用户暂停。
- **已经在途。** 暂停阻止新的问候预留，无法撤回已交给宿主的投递。继续核对在途回执。旧记录没有 `contact_pause` 时按未暂停处理。

## 为什么没有收到问候

从上到下检查。关闭问候或选中了别的 Agent 时，Her 不为本次任务添加指引，也不读取偏好。进入检查后若条件不足，插件会要求模型仅返回 `NO_REPLY`。这与“任务根本没运行”是两种情况。

| 现象或原因码 | 先核对 |
| --- | --- |
| 没有任务运行记录 | 调度器、任务开关、Agent 和时间。启用 `skipIfScratchEmpty` 时，显式空的 scratch 可能跳过检查 |
| `missing_last_user_message`、`scope_unavailable` | 是否发生过一次可信私聊，任务能否唯一核实收件人。启用任务本身不证明目标有效 |
| `multi_contact_workspace` | 是否出现第二个联系人或不同频道、账户。`singleUserGuard: false` 不能绕过 |
| `opted_out`、`temporarily_paused` | 先尊重联系人的选择，核对用户时区。换偏好或普通聊天均不会解除 |
| `quiet_hours`、`timeline_busy_or_sleeping` | 当前是否在活动窗外、人物睡眠窗内、睡觉或洗澡 |
| `min_interval_not_reached`、`penalty_threshold_not_reached` | 同时查静默时长、成功问候间隔与未答次数 |
| `pending_send_inflight` | 有待确认的发送。等待匹配回执或下次检查清理超时预留 |
| `migration_blocked`、`state_unavailable` | 核对旧版状态、当前记录和 USER 读取安全性，保留原文件后排查 |

## 身份与投递

**接收消息。** `message_received` 按会话、联系人和消息去重。只接受相互印证的渠道、账户、发送者、会话与私聊地址。群组、话题、转发、身份缺失或冲突时不参与。旧指纹在下次匹配的可信私聊中升级，升级前保持静默。

**核实目标。** 任务的 Agent、工作区与会话必须匹配。提供 `chatId` 时，渠道、账户、收件人必须与主联系人一致。已有的所有者配置也须一致。第二位联系人或相同 ID 从其他渠道或账户出现时暂停问候。

**宿主未提供地址。** OpenClaw `2026.12.21` 的此类任务须有 `agent:<agent>:cron:<job>:run:<run>` 会话，以及唯一的、已经存在的 `commands.ownerAllowFrom` 绑定。可用格式为 `account:<channel>:<account>:<sender>`，默认账户还支持 `<channel>:<sender>`。裸 ID、通配符、多人或缺失时保持静默。此设置涉及宿主命令权限，切勿仅为问候扩权。setup 和 doctor 只提示，不修改它。

运行时从当前宿主的 `openclaw/cli-entry` 核实入口，拒绝工作区入口。用当前 Node 执行一次只读的 `openclaw automations get <job-id> --json`，不通过 shell 或 PATH。任务必须仍启用且仅向所有者投递。超时 15 秒、失败或中止时保持静默，不保存响应。直接目标、非目标 Agent、普通聊天和禁用问候均不启动此进程。

**预留和回执。** 判定与预留在一次条件写入中完成，写入前复查目标。`message_sent` 核对宿主提供的会话、运行、频道、账户和收件人，目标缺失时用联系人指纹辅助匹配。只有匹配的成功回执才增加未答次数。未提供的字段无法作为确认依据。

## 旧版同意状态

- v2 文件默认位于 `memory/engagement_state.json`。setup 将原有 `canonicalMemoryRoot` 保留为 `legacyEngagementRoot`。目录应在工作区内，文件应为 v2 `schema_version: "1.0"` 的正常 JSON。不要删除原文件或用空对象替换。
- 首次使用时，每个 agent 和工作区单独通过 `observe` 与 `compareAndApply` 导入拒收、多人冲突、主联系人指纹、最后互动和问候时间、连续未回复次数。迁移过程中收到的新拒收优先。旧发送处于 pending 时，按其开始时间保留冷却期，不复用旧会话或目标。成功导入后不再重复覆盖新选择。
- 未配置旧目录且没有文件或备份时，按全新工作区处理。指定目录缺少预期文件、只剩 `.bak`、文件损坏、超过 256 KiB 或路径越界时，问候返回 `migration_blocked`。核实原始来源和最新拒收情况后，从可信备份恢复完整文件。下一次读取会重新验证。在确认所有相关 agent 完成迁移前保持备份可用。
- 预览版使用工作区键保存的拒收和限频限制会保守继承。原先无法归属的事件和人设缓存不会在新分区显示。移动工作区或重命名 agent 会产生新分区，操作前备份宿主数据并重新核实授权。降级前恢复相应版本的备份。

**回退前**　先关闭问候并备份原状态。旧版可能不识别 `contact_pause`，也可能只读原有 PROFILE 投影。核实暂停到期、拒收和授权后再考虑启用，保留更新的用户选择。
