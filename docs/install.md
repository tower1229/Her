# 安装、检查与升级 Her

[文档首页](README.md) · [已有安装](#已有安装如何升级) · [主动问候](proactive-greeting.md) · [本机同步](#维护者同步本机副本)

## 选择来源

- **要使用本文描述的全部功能**　从当前源码构建，使用同一份源码里的命令行工具。`Unreleased` 下的改动可能还没进入市场安装包，版本号相同也要核对来源。
- **安装已发布版本**　选择可信的 ClawHub 包。检查该版本的说明和支持的参数，配合相同发布版本的命令行工具使用。

需要 OpenClaw `>=2026.12.21` 和满足宿主要求的 Node.js。插件声明的下限是 `24.0.0`。锁定宿主 `2026.12.21` 需要 `>=24.16.0 <25 || >=26.1.0`，CI 使用 Node.js `24.24.0`。

安装前备份配置、宿主状态和工作区。先确认目标 Agent、配置路径与现有安装位置。下例使用默认工作区，适用于 PowerShell 和常见 Unix shell。若有多个 Agent，请换成实际目录。

### 从源码安装

在仓库根目录运行。已构建的本地包可从 `openclaw plugins install` 开始。接受能力前先审查来源及申请内容。详见 [OpenClaw 插件命令](https://docs.openclaw.ai/cli/plugins)。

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

### 安装市场版本

```sh
openclaw plugins install clawhub:stella-timeline-plugin
openclaw plugins enable stella-timeline-plugin
```

确认 npm 上有同版工具后运行。下例以 `3.0.0` 为例，使用前换成你安装的版本。`npm exec` 可能下载并运行该包。

```sh
npm exec --package=stella-timeline-plugin@3.0.0 -- openclaw-timeline-setup --workspace "$HOME/.openclaw/workspace"
npm exec --package=stella-timeline-plugin@3.0.0 -- openclaw-timeline-doctor --workspace "$HOME/.openclaw/workspace"
openclaw plugins list
```

## 启用原生自拍

需要拍照时，单独安装并启用 [Stella Selfie](https://github.com/tower1229/Stella-Selfie)。只有 `stella-selfie` 注册 `stella_selfie`。当两个插件在同一进程内共享注册表，且 Agent 和工作区匹配时，Stella 自动发现 Her 的 [SceneProvider v2，兼容 v1 只读接口](tri-component-contract-v2.md#视觉工具如何接入)。仅安装 Her 也能维护时间线。

在现有配置中合并所需字段。保留其他插件、模型和工具授权。以下只列出相关部分。

```json
{
  "plugins": {
    "entries": {
      "stella-timeline-plugin": { "enabled": true },
      "stella-selfie": {
        "enabled": true,
        "config": { "AvatarMaxRefs": 1 }
      }
    }
  }
}
```

**从旧版迁移时先备份配置。** 将原 Her `config.selfie` 中的模型和头像选项移到 `plugins.entries.stella-selfie.config`，去掉旧子项及 Stella 的 `standalone` 开关。Her 的 doctor 会提示旧键，setup 会移除旧配置，不会代为迁移。旧 Skill 配置不再生效。

1. 使用支持参考图编辑的宿主模型，认证保留在 OpenClaw 中。`plugins.entries.stella-selfie.config.model` 优先于 `agents.defaults.mediaModels.image.primary`。
2. 在工作区的 `IDENTITY.md` 设置 `- Avatar: assets/portrait.jpg`，换成已获授权的本地文件。默认使用一张参考图。可按需设置 `AvatarMaxRefs`、`AvatarBlendEnabled`、`AvatarAllowedRoots`。参考图和画面描述会发给所选图片提供方，可能收费。
3. 按现有权限策略检查目标 Agent 能否使用 `timeline_resolve`、`timeline_transition` 和唯一的 `stella_selfie`，按宿主提示重启网关。无需开放脚本执行权限。
4. 在获准的本人私聊中用 `/timeline` 核对已有活动，再请求当前照片。没有匹配的提供者时，仅能指定 `setting` 拍创作照。使用 v2 时，可直接以“发张自拍”开场。Stella 先预检参考图，Her 再复用现场或尝试按档案补全。遇到 v1 空窗或 v2 无可用场景时停止拍摄。问候授权与自拍分开，安装相机不会自动发图。

## 怎样确认已经生效

1. **核对配置。** `doctor` 输出 `ok`、`issues`、`warnings` 和 `info`。有错误时退出码非零。缺少可选 PROFILE 会有提示，不影响独立使用。检查 `info.workspaceDir` 和 `info.configPath` 是否指向同一套安装。
2. **核对加载。** 按宿主提示重启 Gateway。插件列表应能找到启用的 `stella-timeline-plugin`。如未加载，先看安装记录、插件允许列表和权限。
3. **核对时间线。** 在对话中发送 `/timeline`。它直接返回 `now`、`active_instant`、`active_macro` 和 `recent_count` 等状态。没有场景时前两类事件都可以为空。
4. **核对场景。** 让 Agent 开始一次散步，再问“刚才在做什么”。如状态中有活动但回答没用到，检查 `enablePromptTimelineContext` 和提示修改权限。若没有记录，先区分显式切换与[后台提取](timeline-llm-runtime-boundary.md)。

## setup 会改什么

配置项位于 `plugins.entries.stella-timeline-plugin` 下。`setup` 更新纯 JSON 配置，保留受支持的已有选项并去掉旧的无效键。`doctor` 只读。两者都不会改写 `AGENTS.md`、`SOUL.md`、`HEARTBEAT.md` 或 `memory/`。

| 参数或配置 | 用途 |
| --- | --- |
| `--workspace <dir>` | 指定现有工作区。省略时普通 setup 和 doctor 使用当前目录 |
| `--openclaw-config <path>` | 显式选择配置。也可用 `OPENCLAW_CONFIG_PATH`，否则遵循宿主状态目录与 profile |
| `--no-configure-openclaw` | 让 setup 跳过写配置。只做检查请直接运行 doctor |
| `hooks.allowConversationAccess` | 允许读取对话执行后台提取。缺省补为 `true`，显式 `false` 保留 |
| `hooks.allowPromptModification` | 允许补充时间线和问候提示。未显式配置时从 `allowPromptInjection` 迁移，否则默认 `true`。旧键移除 |
| `config.proactiveGreeting.enabled` | 首次安装为 `false`，普通 setup 保留已配置的开关。仅在核对同意和目标后按[问候指南](proactive-greeting.md)启用 |

模型处理由宿主提供。`/timeline` 和 `read_only_fast` 不调用模型。场景生成、符合条件的回复提取和缺少档案时的旧资料提取可能使用宿主模型。参阅[运行配置](architecture.md#运行配置)。

## 已有安装如何升级

- **从 v2 升级。** 备份原状态和 `memory/engagement_state.json` 及其备份。执行普通 setup 迁移旧配置，再跑 doctor。先处理[迁移阻塞](proactive-greeting.md#旧版同意状态)。清点旧工作区的每日日志和问候指令，确认来源后再移除重复指令。
- **升级 v3。** 沿用原安装渠道，核对插件来源与随包 Skill，避免同时加载不同版本。配置已兼容时只运行同版本的 doctor。需要迁移配置时再审阅并运行 setup。Agent 改名或移工作区会改变存储分区，先备份再核实迁移结果。
- **回退。** 先关闭问候，保存最新拒收、暂停和未答记录。回退插件和相配套的配置后先验证时间线。旧版不能识别临时暂停时，继续保持问候关闭。不要用旧备份覆盖更新的拒收。

### 用本地归档更新已启用的 v3

保留旧包，记下来源提交和 SHA-256。先用 `/timeline` 记录现有事件，再备份配置、工作区和宿主状态。确认安装来源和所需能力后，在相同版本的源码根目录执行以下命令。若同时更新其他插件，最后统一重启 Gateway。

```sh
openclaw plugins install ./stella-timeline-plugin-3.0.0.tgz --force --no-enable --accept-capabilities
openclaw config validate
openclaw gateway restart
openclaw plugins inspect stella-timeline-plugin --runtime
node bin/openclaw-timeline-doctor.mjs --workspace "$HOME/.openclaw/workspace"
```

换成实际工作区路径。核对配置和已有事件，确认插件仍启用。多 Agent 未绑定、目标不唯一或旧版同意记录无法核实，都会阻止问候。此时分别检查时间线和[问候条件](proactive-greeting.md)，保留拒收和暂停记录。

## 维护者同步本机副本

仅用于开发机。该命令会实际替换文件并更新配置。先完成备份，停止目标 Gateway，在已安装开发依赖的源码仓库运行。首次安装优先走上面的插件安装流程。

```sh
npm run sync:local-openclaw
```

命令构建 `dist/`，按打包清单更新状态目录下的 `extensions/stella-timeline-plugin` 和 `workspace/skills/timeline-skill`。状态目录优先采用 `OPENCLAW_STATE_DIR`，否则取配置文件的父目录。隔离安装可显式选择目标。

```sh
npm run sync:local-openclaw -- --extension-dir <extension-dir> --workspace <workspace-dir> --config <config-file>
```

路径重叠、链接或无法识别的安装会中止同步。只替换有差异的清单文件，保留清单外内容。默认把被替换的文件保存在目标下的 `.timeline-backup-*`。`--no-backup` 在成功后移除本次备份。仅在确认产物与当前源码一致时使用 `--no-build`。传入 `--restart` 会在同步完成后自动执行 `openclaw gateway restart`（CLI 不在 PATH 时可通过 `OPENCLAW_CLI_PATH` 指定绝对路径）。启动或重启 Gateway 后再按上面的步骤复查。
