# 庄颜、Her 与视觉工具的协作接口

[文档首页](README.md) · [接收偏好 v1](protocols/interaction-preferences/v1/README.md) · [建档事件](#建档后创建第一个场景) · [长期变化](#确认长期变化后更新人物) · [视觉读取](#视觉工具如何接入)

## 选对需要的接口

| 需求 | 提供方 → 使用方 | 接口 | 不需要什么 |
| --- | --- | --- | --- |
| 传递用户的接收偏好 | 任意提供方 → 任意消费者 | [Interaction Preferences v1](protocols/interaction-preferences/v1/guide.zh-CN.md) | 不依赖插件、工具名、RPC 或特定安装顺序 |
| 了解人物长期特征 | 庄颜或兼容导出方 → Her | [PERSONA_PROFILE.md](PERSONA_PROFILE.md) | 不需要读取庄颜的状态库 |
| 在受管建档后记录初始场景 | 庄颜 → Her | `persona_lifecycle_v2` | 不要求生成头像 |
| 把确认过的稳定变化交回人物档案 | Her → 庄颜 | `after_tool_call_v2` | 不直接写受管文件 |
| 为自拍等用途读取场景 | Her → Stella-Selfie 或其他消费者 | [`result.consumption`](timeline-consumption-protocol.md) | 不要求修改人物档案 |

**两套版本独立演进。** v1 定义用户偏好，v2 描述现有插件如何交换生命周期和演化事件。使用偏好的第三方无需发出或伪装任何工具事件。下文描述 Her 和庄颜这一侧的接口，其他插件如何启用自身能力以其实现为准。

## 偏好和人物档案分别读取

[OpenClaw 绑定](protocols/interaction-preferences/v1/openclaw.md)使用同一用户工作区里的 `USER.md`。庄颜在初始化时写入五项，受管私聊按本轮请求选择行为。Her 只在已授权的问候中读取三项。外显与情绪上限约束措辞，亲近值还改变等待门槛。

- 手写一个合法字段也可互通。无需新建 JSON、触发事件或更新人物版本。
- `persona/PERSONA_PROFILE.md` 提供长期人物事实。只有 USER 文件或区块确实缺失，Her 才会考虑 PROFILE 里的兼容亲近值。部分区块不从旧档案补全。
- 例如用户从 `proactive` 改为 `reserved`，下一次合格私聊应给用户空间。已授权的问候按新的 10 小时 30 分静默和 36 小时成功问候间隔检查。默认门槛和未答惩罚见[计算表](proactive-greeting.md#问候要等多久)。

## 建档后创建第一个场景

宿主钩子名为 `after_tool_call`。Her 检查实际工具名、工具错误、结果的 `ok`、事件协议、动作与作用域。工具结果可从 `event.result.details` 或 `content[0].text` 的 JSON 中读取。以下示例仅列出与场景有关的结果字段，路径为合成示例。

```json
{
  "ok": true,
  "lifecycle_event": {
    "protocol": "persona_lifecycle_v2",
    "action": "initialized",
    "revision": 1,
    "workspace_dir": "/srv/example/workspace",
    "agent_id": "main",
    "home_city": "Hangzhou",
    "home_country": "CN",
    "home_timezone": "Asia/Shanghai",
    "base_environment": "临街公寓",
    "default_home_style": "浅米色针织家居服"
  }
}
```

| 实际工具 | 合法动作 | Her 的处理 |
| --- | --- | --- |
| `persona_interview_advance` | 无建档动作 | 只标记本轮不做后台提取，包括嵌套调用 |
| `persona_commit_initialization` | `initialized` | 写入首个场景 |
| `persona_rebuild_managed_profile` | `rebuilt` | 截断旧活跃场景，再记录新场景 |

庄颜完成写入后附加工作区绝对路径、Agent、正整数版本和可用的人物字段。Her 依据本地时间、地点和居家穿着选择场景，不调用模型。工具与动作冲突、作用域不符或结果失败时跳过。建档事件中没有头像状态、生成提示或 USER 内容。

同一作用域、动作和版本对应同一个持久化事件 ID。并发、重载和重试共用去重索引。旧事件缺版本时使用工具调用 ID，两者皆无时不能保证跨调用去重。补装 Her 或执行 `/persona recover` 不会重放过去的建档钩子。用 `/timeline` 检查，不要为补场景重建人物。

## 确认长期变化后更新人物

一次旅行可以只记录场景。用户已确认长期搬家，才需要提交 `relocation`。流程如下。

1. Agent 调用 `timeline_transition` 时可提供 `personaPatch`。Her 校验时间、场景和补丁。可选补丁不能构成有效变化时，不附加演化事件。
2. Her 先提交场景，成功后才在 `transition.persona_effect` 返回规范化事件。工具结果中的 `ok: true` 表示场景已提交。庄颜是否完成演化要另查 `/persona status` 和 `/persona doctor`。
3. 庄颜只接收真实的 `timeline_transition` 成功结果。它核对 Agent、工作区、事件 ID、允许字段和摘要，在受管工作区原子更新版本，再同步文件。无庄颜时，Her 的场景仍然可用。
4. 事件 ID 和摘要相同的重放不再递增版本，只修复未完成的同步。同一 ID 携带不同摘要会被拒绝。只有搬家还会定点更新 IDENTITY 的地理字段。SOUL、MEMORY、USER、头像保持原样。

### 实际载荷结构

下例是 `event.result.details.transition.persona_effect`，与 JSON 文本中的同名字段等价。示例 ID 应对应已写入的 `transition.event_id`。`after_tool_call_v2` 是载荷版本，宿主钩子仍叫 `after_tool_call`。

```json
{
  "protocol": "after_tool_call_v2",
  "transition_event_id": "trans-069e26ee-8802-44ce-9374-b5fe06ed1016",
  "patch": {
    "type": "relocation",
    "city": "Hangzhou",
    "country": "CN",
    "timezone": "Asia/Shanghai"
  },
  "patch_digest": "sha256:594e1f9a85b4122dc9483978a56e2ea8260972e10a498eb66dab0e54b8c914e3",
  "workspace_dir": "/srv/example/workspace",
  "agent_id": "main"
}
```

### 六类允许的补丁

每次选择一个 `type`。只传本行允许的字段，禁用任意文件写入和整份人物替换。普通字段是单行字符串，`_add` 和 `_remove` 接收字符串数组。后三类至少提供一项非空修改。

| `type` | 可用字段 |
| --- | --- |
| `relocation` | 必填 `city`，可选 `country` 和 `timezone` |
| `career_change` | 必填 `occupation_style` |
| `durable_rhythm_change` | 必填非空 `windows`，只提交要改的活动 |
| `appearance_style_shift` | `default_home_style`、`default_outing_style`、`default_exercise_style`、`aesthetic_bias`、`style_constraints_add`、`style_constraints_remove` |
| `living_environment_change` | `base_environment`、`common_zones_add`、`common_zones_remove`、`plausible_locations_add` |
| `durable_habit_change` | `long_term_habits_add`、`long_term_habits_remove`、`durable_commitments_add`、`important_non_temporal_facts_add`、`plausible_activities_add` |

`windows` 的键限于 `sleep`、`breakfast`、`lunch`、`dinner`、`work_or_study`、`exercise`、`errands` 和 `nightlife`。每项可以是一个区间、1–3 个区间组成的数组，或 `{"ranges":[...]}`。`start` 和 `end` 使用不同的 `HH:MM`，允许跨午夜。

```json
{
  "type": "durable_rhythm_change",
  "windows": {
    "sleep": { "start": "23:30", "end": "07:00" }
  }
}
```

### 怎样复核摘要

1. 只取对应域的已知字段。字符串去掉首尾空白，省略空值。字符串数组逐项去空白和空值，按首次出现顺序去重，省略空数组。时间区间先按结构校验。
2. 仅对 `patch` 递归排列对象键，按 JavaScript `Object.keys(...).sort()` 顺序。保留数组顺序。用紧凑 JSON 序列化，不加缩进或末尾换行。
3. 对 UTF-8 字节计算 SHA-256，取小写十六进制并加 `sha256:` 前缀。该值用于核对内容与重放，不授予写入权限。

上面的搬家示例使用以下完整输入。

```text
{"city":"Hangzhou","country":"CN","timezone":"Asia/Shanghai","type":"relocation"}
```

## 视觉工具如何接入

需要结构化画面时，从 `timeline_resolve` 的 `result.consumption` 读取当前场景、服装与可用的视觉细节。只允许查已有记录时使用 `read_only_fast`。没有可用场景时保留空值，不能把人物的默认穿着说成已证实的当前状态。

图像生成、头像文件和用户授权归视觉工具或用户自己管理。Her 的初始场景不发起图片生成。视觉工具无需读取 USER 偏好或内部事件存储。字段和空结果见[时间线读取指南](timeline-consumption-protocol.md)。

## 怎样验证联动

用[联合验收步骤](interaction-acceptance.md)分别测试单装和两种加载顺序。核对一次成功建档只生成一个初始场景、采访没有被当成生活事实、重复补丁不重复升版、手改 USER 不改人物版本，以及未启用问候时不会读取偏好用于联系。
