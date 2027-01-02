# 安装、升级与回退

按[安装步骤](../README_ZH.md)构建并安装。确认 `openclaw plugins list` 中 `stella-timeline-plugin` 加载自预期位置。只部署可信来源。安装原生插件会授予进程内代码执行能力。

在本人 WebChat 主会话或私有 dashboard 使用。宿主有可靠本人私密受众证明的直接私聊也可使用时间线工具。默认 `coding` 和 `full` 支持两个工具。无需修改工具或 Hook 策略。用 `/timeline` 查看已发生的事。只关闭自动提示时，Agent 可主动查询。要停用插件，可通过宿主禁用该插件并重载。

## 从 v4 升级

1. 备份原包、配置、工作区和宿主状态。停止旧写入、排空运行，核实[旧问候](proactive-greeting.md)和在途任务。保留旧退订资料。
2. 安装 v5，复核宿主显式限制、设备和资料来源。旧的 `lifeAgents`、`enablePromptTimelineContext`、`allowPersonaInPrompt` 和 `allowLegacyImport` 仅兼容读取，忽略其值。旧许可命令失效。所有符合条件的 Agent 均可自主生活。若不希望读取公开档案，选择 `personaSource: "none"`。见[资料来源与隐私](timeline-llm-runtime-boundary.md)。
3. 重启网关并打开新的本人私聊。沿用原 Agent 与工作区。首次识别时沿用能验证的旧事件分区。路径别名以后按实际目录复用。多份历史或无法确定归属时隔离保留，不做自动合并。升级本身不导入旧资料，不生成事件。
4. 可选 `openclaw-timeline-doctor --workspace <path> --agent <id>` 检查静态配置。只有需要清理已废弃字段时才运行 `openclaw-timeline-setup --workspace <path>`。两者均可加 `--openclaw-config <path>`，仅处理普通 JSON。保留宿主禁用和拒绝策略。最终可用性取决于实际会话，离线诊断无法证实的项目标为 `unverified`。

回退时先暂停写入并备份新增成果。在隔离副本验证旧包与旧配置能读取所需记录和分区。旧版不识别新绑定，不能确认时保留现有状态并用兼容读者恢复，不覆盖新记录。
