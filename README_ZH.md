# Her · 让 OpenClaw 的对话有时间线

[English](README.md) · **简体中文** · [文档中心](docs/README.md) · [安装与升级](docs/install.md) · [接收偏好协议](docs/protocols/interaction-preferences/v1/guide.zh-CN.md)

<img src="assets/icon.png" alt="Her" width="80" height="80" align="right">

> “你刚才说去散步了，现在回来了吗？”

回答这句话，得知道散步什么时候开始、预计多久、后来有没有改变计划。Her 为 Agent 维护一条持续的生活时间线。它可以接着上次的场景聊，也能在你只想改一段代码时，把生活细节留在背景里。

和庄颜、Stella-Selfie 一起使用时，Her 会复核[城市名称和时区](assets/cities.md)，把已确认的地点、穿搭、光线和长事件阶段提供给自拍。即使第一句话是“发张自拍”，Stella 也能在核验头像后请求 Her 按人物档案、当地季节与作息补全当下。追问“你在干嘛”可以复用同一段活动。历史回看保持只读。旅行地点不明时不会填入今天的常住地。见[三件套接口](docs/tri-component-contract-v2.md)。

[启用原生自拍](docs/install.md#启用原生自拍)后，可以让她先去商场，等到店再试衣、镜拍、离店拍前摄。照片随当前私聊返回。出发和抵达分开记录，回忆照片不改变当前地点。

## 先试一段对话

| 你可以说 | 看什么 |
| --- | --- |
| `/timeline` | 直接查看当前场景、持续事件和近期记录数。新工作区可以是空的，不调用模型 |
| “陪我散步半小时吧。” | Agent 可通过 `timeline_transition` 记录场景变化。再查状态，核对[动作和时间](docs/timeline-consumption-protocol.md#用一次散步验证读写) |
| “刚才在做什么？” | 利用已有场景回答。更早的回忆或需要细化的长事件可用 `timeline_resolve` |
| “把这段话译成英文。” | 直接完成任务，无需交代地点或穿着 |

场景属于 Agent 的生活叙事。生成的片段不能用来证明用户做过什么。需要区分已有记录与模型补全时，参阅[时间线读取指南](docs/timeline-consumption-protocol.md)。

## 安装当前源码

Her 可独立运行。需要 OpenClaw `>=2026.12.21`。以 `2026.12.21` 为例，Node.js 需满足 `>=24.16.0 <25 || >=26.1.0`。先备份配置、状态和工作区。核对源码和插件请求的能力，在仓库根目录执行。将示例路径换成目标 Agent 的实际工作区。

```sh
npm ci --ignore-scripts
npm run verify
npm pack --offline --ignore-scripts
openclaw plugins install ./stella-timeline-plugin-3.0.0.tgz --accept-capabilities
openclaw plugins enable stella-timeline-plugin
node bin/openclaw-timeline-setup.mjs --workspace "$HOME/.openclaw/workspace"
node bin/openclaw-timeline-doctor.mjs --workspace "$HOME/.openclaw/workspace"
openclaw plugins list
```

按宿主提示重启 Gateway，确认 `stella-timeline-plugin` 已启用，再发送 `/timeline`。首次安装默认关闭主动问候。已有安装、非默认配置或使用 ClawHub 时，先看[安装与升级](docs/install.md)。

## 想让 Agent 主动问候时

Her 只在用户已同意、宿主任务与私聊目标均通过核验时提供问候提示。投递由 OpenClaw 处理。先看[如何开启、暂停和排查](docs/proactive-greeting.md)。

用户本人、第三方设置页或[庄颜](https://github.com/tower1229/Zhuang-Yan)都能在当前工作区的 `USER.md` 写入偏好。已有列表时只改对应字段。

```markdown
- Support reception mode:
  - closeness_preference: reserved
```

`reserved` 让问候多等一会儿，给你留出空间。外显程度和情绪上限只影响措辞。手改后下一次合格检查会读取新值。写入任一偏好都不会开启问候。

## 和庄颜一起使用

- **建档后**　庄颜提供稳定的人物档案。成功的初始化或重建事件可让 Her 记录首个场景。访谈中的轮次跳过当下补全和后台提取，取消后恢复。用 `/persona init` 开始的访谈需要新版庄颜提供当轮标记。
- **日常对话**　庄颜把五项接收偏好用于本人私聊。Her 只补充时间线，问候只用其中三项。
- **发生长期变化**　确认搬家等变化后，Her 可提交六类受限补丁，由庄颜核验并更新受管档案。直接改写 SOUL 或 MEMORY 不会自动改动 PROFILE。

接入其他生态可从[一个字段和离线示例](docs/protocols/interaction-preferences/v1/guide.zh-CN.md)开始。涉及人物演化或视觉场景时，再读[协作接口](docs/tri-component-contract-v2.md)。
