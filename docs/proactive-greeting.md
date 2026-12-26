# 主动问候与 v2 迁移

适用于 `stella-timeline-plugin` v3.0 和 OpenClaw `>=2026.12.21`。新安装默认关闭问候。问候由宿主的自动化任务发起，插件通过 `heartbeat_prompt_contribution` 提供是否问候的提示。插件不会自行发送私聊。

## 配置和确认目标

1. 备份 `openclaw.json`、宿主状态与旧工作区。先按[安装说明](../README_ZH.md)运行普通 `setup`。如果仍有 `agents.defaults.heartbeat` 或单独 agent 的旧配置，使用 `openclaw doctor --fix` 迁移，再检查结果。
2. 运行 `openclaw automations list --all` 和 `openclaw automations show <job-id>`。确认该任务由宿主初始化或从旧监控迁移而来，核对 agent、会话、提示词、频率和所有者私聊。普通任务改名并不能获得旧 Hook。公开列表无法证明宿主内部的任务登记记录。
3. 执行 `openclaw-timeline-setup --workspace <dir> --enable-proactive-greeting --agent <agent-id> --automation-id <job-id>`。默认只匹配唯一的 `Proactive check (<agent-id>)` 或 `Proactive check`。重命名或迁移任务需要显式提供 ID。多个 agent 共用同一插件配置时仅允许选中的 `proactiveGreeting.agentId` 贡献问候。
4. 执行 `openclaw-timeline-doctor --workspace <dir> --agent <agent-id> --automation-id <job-id>`。它只读核对状态。使用与 setup 相同的 `--openclaw-config <path>` 或 `OPENCLAW_CONFIG_PATH`。若 CLI 不在 PATH，可用 `OPENCLAW_CLI_PATH` 指向可信的绝对可执行路径或 `openclaw.mjs`。

两个命令要求调度器可用、任务属于选中的 agent、`payload.kind` 为 `agentTurn`、`delivery.mode` 为 `announce`、`delivery.target` 为 `owner` 且没有显式频道或收件人覆盖。setup 只启用已有任务并回读确认，保留任务的调度和投递设置。删除的任务不会自动重建。宿主首次配置的任务默认关闭。若任务启用了 `skipIfScratchEmpty`，显式空的 scratch 会跳过检查。详见 [OpenClaw 的迁移和调度说明](https://docs.openclaw.ai/gateway/heartbeat)。

若要暂停插件问候，将 `proactiveGreeting.enabled` 设为 `false`。若还需暂停整个任务，先核对其余职责，再运行 `openclaw automations disable <job-id>`。诊断只确认配置与任务字段，实际消息送达请核对 [Automations 运行历史](https://docs.openclaw.ai/cli/cron)。

## 旧版同意状态

- v2 文件默认位于 `memory/engagement_state.json`。setup 将原有 `canonicalMemoryRoot` 保留为 `legacyEngagementRoot`。目录应在工作区内，文件应为 v2 `schema_version: "1.0"` 的正常 JSON。不要删除原文件或用空对象替换。
- 首次使用时，每个 agent 和工作区单独通过 `observe` 与 `compareAndApply` 导入拒收、多人冲突、主联系人指纹、最后互动和问候时间、连续未回复次数。迁移过程中收到的新拒收优先。旧发送处于 pending 时，按其开始时间保留冷却期，不复用旧会话或目标。成功导入后不再重复覆盖新选择。
- 未配置旧目录且没有文件或备份时，按全新工作区处理。指定目录缺少预期文件、只剩 `.bak`、文件损坏、超过 256 KiB 或路径越界时，问候返回 `migration_blocked`。核实原始来源和最新拒收情况后，从可信备份恢复完整文件。下一次读取会重新验证。在确认所有相关 agent 完成迁移前保持备份可用。
- 预览版使用工作区键保存的拒收和限频限制会保守继承。原先无法归属的事件和人设缓存不会在新分区显示。移动工作区或重命名 agent 会产生新分区，操作前备份宿主数据并重新核实授权。降级前恢复相应版本的备份。

## 运行规则

`message_received` 按会话、联系人和消息去重。明确拒收会阻止问候，普通对话不会恢复。默认的 `singleUserGuard` 检测到多个联系人后暂停问候。未互动、已有待确认发送、处于睡眠或洗澡场景、命中人设睡眠窗或不在活动时间内时，也会要求模型只回复 `NO_REPLY`。读取状态失败时同样要求静默。

| 设置 | 默认值 | 行为 |
|---|---|---|
| `activeHoursStart` / `activeHoursEnd` | 09:00 / 21:30 | 使用插件或宿主的 `userTimezone`，否则优先参考人设时区 |
| `idleThresholdHours` | 7 | 达到静默门槛才允许问候，最低 4 小时 |
| `minHoursBetweenCheckins` | 24 | 两次成功问候之间的基础间隔 |
| `unansweredPenaltyThreshold` / `unansweredPenaltyIdleHours` | 2 / 72 | 未回复次数达到阈值后提高静默门槛 |
| `pendingSendTimeoutMinutes` | 20 | 未收到匹配回执时，下次检查清理过期预留 |

时间窗口包括起点，不含终点。支持跨午夜，例如 `22:00` 到 `07:00`。`24:00` 仅可用于终点。配置时请提供有效的 IANA 时区和正整数门槛。无法核实当地时间、时段或持久化同意状态时，问候会保持静默。v3 记录损坏时保留原记录，先从可信备份恢复，再核对联系人和拒收标记。

`closeness_preference` 为 `proactive` 时，静默门槛和发送间隔分别乘 0.75 和 0.85。`reserved` 时两者乘 1.5，其他情况保持原值。判定和发送预留在同一次 CAS 中完成。`message_sent` 核对宿主提供的会话、运行、频道、账户和收件人字段。缺少投递目标时使用已知联系人指纹辅助匹配。只有成功的匹配回执才增加未回复次数。未提供的字段无法用于确认，因此应在真实渠道启用前核实收件人。
