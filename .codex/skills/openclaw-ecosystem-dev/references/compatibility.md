# 版本和运行环境

## 先确定实际目标

从用户指定的部署、锁文件、插件的 `openclaw.compat` 和项目验证记录确定目标。区分本地 CLI、远端 Gateway 与加载插件的进程。README 的已验证版本只证明那次验证。多版本支持需要分别验证，不能从本机结果推断。

本机定位时优先沿调用方的解析逻辑反查。插件开发时先看项目 `node_modules/openclaw` 和锁文件，再确认部署进程加载的版本。Windows 可用 `Get-Command openclaw -All` 查看候选，检查启动脚本指向的 Node 入口。Unix 用 `command -v openclaw` 并解析符号链接。不要将 `.cmd`、`.ps1`、`.bin` 或 Agent 工作区当作包根。

用于离线检查的包根是包含 `package.json` 且 `name` 为 `openclaw` 的绝对目录。记录包版本，比较当前 Node 与双方 `engines.node`。无法取得目标安装包时，查目标版本的源码或声明，明确标注推断范围。无需为定位问题安装最新版或读取用户凭据。

## 文档和运行行为冲突时

1. 从对应官方页面或随包 `docs/` 确认语义和版本。涉及升级时再查[兼容性](https://docs.openclaw.ai/plugins/compatibility)与[迁移记录](https://docs.openclaw.ai/plugins/sdk-migration)。旧链接跳转时追到实际章节。
2. SDK 从 `package.json` 的 `exports` 进入，沿类型重导出找到实际参数和返回值，再核对实现使用的字段。排查可追踪打包文件，业务代码只依赖[公开 SDK 子路径](https://docs.openclaw.ai/plugins/sdk-subpaths)。CLI 检查目标命令的 `--help` 和真实返回结构，避免把启动提示当作 JSON。
3. 用同一输入对比目标版本，优先离线夹具。将差异明确到方法、字段、失败表现和证据。若文档示例与实测冲突，保持已经验证的目标行为并补回归。只有确认存在不同契约时才引入版本分支。

## 根据症状排查

- **上下文缺失或串用**。核对当前 Agent、[工作区与沙箱](https://docs.openclaw.ai/concepts/agent-workspace)、[会话键](https://docs.openclaw.ai/concepts/session)和实际注入的[系统提示](https://docs.openclaw.ai/concepts/system-prompt)。区分本轮注入、会话历史、[长期记忆](https://docs.openclaw.ai/concepts/memory)与[会话工具](https://docs.openclaw.ai/concepts/session-tool)的可见范围。检查跨 Agent、跨群聊和新会话的隔离。
- **事件没触发**。先区分插件注册的 Hook 和独立 [Gateway Hook](https://docs.openclaw.ai/automation/hooks)。后者用 [hooks list / info / check](https://docs.openclaw.ai/cli/hooks) 核实事件、来源和启用条件。启用 Hook 会执行受信代码，诊断不需要先启用。
- **定时任务没收到消息**。按 [Automations CLI](https://docs.openclaw.ai/cli/cron) 查看 `openclaw automations list --all`、`show <job-id>` 和 `runs <job-id>`，旧版按本机帮助确认 `cron`。分别检查时区和下次触发、所属 Agent 与会话、执行记录和[投递目标](https://docs.openclaw.ai/automation/cron-jobs/delivery)。执行成功仍可能没有投递。新版本已将周期检查纳入自动化，先查[心跳迁移说明](https://docs.openclaw.ai/gateway/heartbeat)，避免重复创建任务或在诊断时运行 `doctor --fix`。
