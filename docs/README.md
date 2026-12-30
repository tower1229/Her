# Her 文档

[中文首页](../README_ZH.md) · [English](../README.md) · [Interaction Preferences v1](protocols/interaction-preferences/v1/README.md)

## 先选要办的事

| 我想…… | 从哪里开始 | 如何确认 |
| --- | --- | --- |
| 让 Agent 接得上之前的场景 | [安装与升级](install.md) | 用 `/timeline` 核对当前事件和近期数量，再跟着[散步示例](timeline-consumption-protocol.md#用一次散步验证读写)试一遍 |
| 让首句自拍和追问一致 | [设计决策](adr/0001-current-scene.md) · [术语](../GLOSSARY.md) | 按[三件套联合验收](interaction-acceptance.md#三件套联合验收)核对事件、观察时间、光照与衣物 |
| 调整主动问候 | [开启、暂停和排障](proactive-greeting.md) | 先确认收件人和授权，再核对静默时间与回复状态 |
| 只改问候的距离或语气 | [公开接收偏好](proactive-greeting.md#公开接收偏好) | 改当前工作区的一行，查看[时间算例](proactive-greeting.md#问候要等多久) |
| 接自己的问卷或提醒服务 | [中文接入指南](protocols/interaction-preferences/v1/guide.zh-CN.md) | 用 Node.js 离线运行[互通示例](protocols/interaction-preferences/v1/examples/verify.mjs) |
| 接入庄颜或视觉工具 | [协作接口](tri-component-contract-v2.md) | 分别验证建档事件、已确认的长期变化和场景读取 |

## 按数据选择接口

| 你需要的信息 | 去哪里取 | 谁维护 |
| --- | --- | --- |
| 用户希望怎样被回应 | [USER 的 v1 区块](protocols/interaction-preferences/v1/openclaw.md) | 用户或选定的提供方。Her 只在获准的问候中读三项 |
| 人物的职业、住处、作息和穿着习惯 | [PERSONA_PROFILE.md](PERSONA_PROFILE.md) | 受管模式由庄颜维护。没有档案也能使用时间线 |
| 当前在做什么、过去发生过什么 | [时间线读取指南](timeline-consumption-protocol.md) | Her 保存事件。查询模式决定能否生成新片段 |
| 是否允许联系、上次是否送达 | [问候状态与投递](proactive-greeting.md#身份与投递) | Her 管理限制和预留，OpenClaw 负责调度与投递 |

## 维护与验证

1. 先读[系统架构](architecture.md)，了解一次对话经过哪些钩子。
2. 对照[模型与程序的分工](timeline-llm-runtime-boundary.md)和[随包 Skill](../skills/timeline-skill/SKILL.md)，判断何时查工具、何时只读已有信息。
3. 按[测试指南](testing-guide.md)做单仓验证，再用[联合验收步骤](interaction-acceptance.md)验证两个安装包。版本差异见[变更记录](../CHANGELOG.md)。

协议目录随 Her 安装包提供。它是庄颜仓库同一版公开规范的离线副本。第三方无需安装其中任一插件。
