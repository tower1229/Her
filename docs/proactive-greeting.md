# 主动问候 v3 规范（Proactive Greeting）

> 适用：`stella-timeline-plugin` v3.0 + OpenClaw `>=2026.12.21`
> 关键变更：**彻底移除已退役的 `HEARTBEAT.md` 与 `memory/engagement_state.json`**，全面迁至 `openKeyedStoreV2` + typed hooks + OpenClaw Automations / `heartbeat_prompt_contribution`。

---

## 1. 全链路机制

1. **入站观测（`api.on('message_received')`）**：
   - 按 `messageId` 或内容哈希幂等去重；
   - 更新 `last_user_message_at`，清零 `unanswered_proactive_count`；
   - 维护单用户守卫（`singleUserGuard`）：检测到第二个不同联系人时标记 `contact_scope_status: 'conflict'` 并阻断主动外发；
   - 识别自然语言 opt-out（如“别主动联系我”）与 opt-in（如“可以主动联系我”）。
2. **定时预检（`api.on('heartbeat_prompt_contribution')`）**：
   - 纯代码判定全部规则，**零 LLM 预检**；
   - 不满足时注入拒绝原因并指令模型回复 `HEARTBEAT_OK`；
   - 满足时通过 CAS 原子写入 `pending_proactive_send = true` 与关联标识（`sessionKey` / `runId` / `channel` / `target`），并把**当前 Timeline 活跃场景**、**Persona 语气/亲密偏好锚点**、**当前时段作息倾向（`morning_bias`/`afternoon_bias`/`evening_bias`/`late_night_bias`）**及**长期习惯提示（`long_term_habits`）**融入问候指令。
3. **出站确认（`api.on('message_sent')`）**：
   - 精确校验 `sessionKey` / `runId` / `channel` / `target` 与 pending 记录匹配；
   - 成功时记录 `last_proactive_checkin_at`、`unanswered_proactive_count + 1` 并清理 pending；失败时记录 `last_error` 并清理 pending。
   - 超过 `pendingSendTimeoutMinutes`（默认 20 分钟）未收到回执时自动过期自愈。

---

## 2. 硬性触发规则（全部满足才放行）

1. `proactiveGreeting.enabled === true`（**默认关闭**，需显式开启）
2. `proactive_opt_out === false`
3. 单用户守卫未冲突（`contact_scope_status !== 'conflict'`）
4. 无进行中的 pending 发送（`pending_proactive_send === false`）
5. `last_user_message_at` 存在（从未互动过不主动打扰）
6. 当前本地时间位于白天窗口（默认 `09:00–21:30`，按 `userTimezone` / Persona `home_timezone` 计算），且**不在 Persona 自定义睡眠窗（`persona.world_rhythm_constraints.sleep`）内**（否则返回 `quiet_hours`）
7. **Timeline 状态避让（v3 新增）**：当前活跃事件不能处于 `sleep` 或 `bath`（否则返回 `timeline_busy_or_sleeping`）
8. 距上次成功问候 `>= minHoursBetweenCheckins × intervalMultiplier`（默认基础值 `24h`）
9. 静默时长 `>= max(4h, baseIdleHours × idleMultiplier)`（默认基础值 `idleThresholdHours = 7h`；若连续未回复次数 `>= unansweredPenaltyThreshold`（默认 `2`），基础门槛自动提升至 `unansweredPenaltyIdleHours`（默认 `72h`））。其中倍率由 `persona.soul.closeness_preference` 调制：`proactive`（`idle × 0.75`，`interval × 0.85`）、`reserved`（`idle × 1.5`，`interval × 1.5`）、`respectful`/未设置（`1.0`）

---

## 3. 配置与状态存储

- 状态存储：OpenClaw `openKeyedStoreV2` 命名空间 `timeline-engagement-v3`（`observe` + `compareAndApply` 原子 CAS）。
- 启用方式：运行 `openclaw-timeline-setup --enable-proactive-greeting`，或在 `openclaw.json` 的 `plugins.entries["stella-timeline-plugin"].config.proactiveGreeting` 中配置。
