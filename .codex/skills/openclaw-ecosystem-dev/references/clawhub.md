# 分发与验证

先看仓库脚本如何选择发布目录，再核对[发布说明](https://docs.openclaw.ai/clawhub/publishing)和 [ClawHub CLI](https://docs.openclaw.ai/clawhub/cli)。

- Skill 使用 `clawhub skill publish <skill-dir>`。`openclaw skills` 管理目标 Agent 的技能。不要把批量 `clawhub sync` 当作本地验包。
- 外部原生插件需先核对[插件入口与清单](skills-and-plugins.md)。在 `package.json` 显式声明 `openclaw.compat.pluginApi` 和 `openclaw.build.openclawVersion`，分别依据支持范围和实际构建版本填写。用 `clawhub package publish <source> --family code-plugin --dry-run` 预览解析结果。预览不上传，但可能运行打包步骤，先检查来源与脚本。

## Her 发布检查

- 对照 `CONTRIBUTING.md`、`scripts/plugin-package.mjs` 和 `scripts/release-clawhub.mjs`。在可重建的工作区构建后，用 `npm pack --offline --ignore-scripts` 检查实际归档。确认 `dist/index.js`、`openclaw.plugin.json`、`skills/timeline-skill/SKILL.md`、命令入口和必要资源齐全，排除 `.codex`、时间线记录与本机配置。
- `npm run release:clawhub` 默认预览 `code-plugin`，仍会生成节假日数据、执行验证与冒烟测试、打包，并可能下载 CLI。只读评审查看脚本即可。若要预览指定归档，按贡献指南使用 CLI 并核对来源提交、版本、SHA-256 和发布者。
- `--publish` 会切换到真实 ClawHub 发布，且脚本要求准备前后 Git 工作区均干净。`npm run release` 默认向 npm 发布。仅在对应操作已获授权时执行，上传状态不明时先查注册表。
