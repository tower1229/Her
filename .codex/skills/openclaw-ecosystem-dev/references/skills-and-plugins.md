# Skill 与插件

先从调用方辨认交付物。一个 Skill 可以附带脚本供其他插件加载。仅凭 `plugin.ts` 文件名无法推断需要原生插件清单。

## Skill 的发现与运行

- 从[技能加载规则](https://docs.openclaw.ai/tools/skills)和[配置](https://docs.openclaw.ai/tools/skills-config)核对安装目录、同名遮蔽、`SKILL.md` 的 `name`、`description` 和 `metadata.openclaw.requires`。检查 `skills.entries` 使用的实际键、Agent 允许列表及沙箱内可执行文件。`agents/openai.yaml` 是 Codex 界面元数据，OpenClaw 的发现条件见目标版本说明。
- 工具不可见时分别查技能是否被选中、提供工具的插件或 provider 是否启用、当前会话策略是否允许。提示词无法授予权限。已安装的技能可参照 [Skills CLI](https://docs.openclaw.ai/cli/skills) 检查目标 Agent，注意远端 Gateway 和本地磁盘可能不同。

```sh
openclaw skills info <name> --agent <id>
openclaw skills check --agent <id>
```

- 在支持的版本上用 `openclaw skills lint --agent <id>` 检查该 Agent 的本地技能。仓库修改尚未安装时，直接检查候选目录中的文件和 `{baseDir}` 引用。已有会话可能仍使用先前选中的版本。不要为了检查而覆盖已安装副本。

## 原生插件

将[清单](https://docs.openclaw.ai/plugins/manifest)、[包入口](https://docs.openclaw.ai/plugins/building-plugins)和[运行时注册](https://docs.openclaw.ai/plugins/sdk-entrypoints)分开核对。

| 文件 | 检查 |
| --- | --- |
| `openclaw.plugin.json` | `id` 和内联 `configSchema` 必填。没有配置项时也提供空对象的 schema。若声明 `skills`，逐个确认随包路径。 |
| `package.json` | 核实 `openclaw.extensions` 等实际入口与目标版本约定。发布的外部插件指向随包构建的 JS，源码开发场景按宿主支持方式处理。 |
| 插件入口 | 对照 SDK 注册工具、Hook 或能力。工具名、参数、返回值与随包指引一致。检查[工具注册与可选工具](https://docs.openclaw.ai/plugins/sdk-overview/tools-and-commands)以及启用策略。 |

无配置项的最小原生插件清单示例

```json
{
  "id": "example",
  "configSchema": { "type": "object", "properties": {}, "additionalProperties": false }
}
```

在可信插件构建后，若目标版本支持，使用 [plugins validate](https://docs.openclaw.ai/cli/plugins/authoring) 核对包元数据与入口，如 `openclaw plugins validate --root <plugin-dir> --json`。另查最终压缩包中的 JS、清单和技能资源。清单有效仍需验证注册结果、拒绝非法参数和权限受限时的行为。
