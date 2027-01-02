# 测试指南

使用锁定依赖和隔离数据。在 Node.js 24.24.0 或受支持的 26 版执行 `npm ci --ignore-scripts`、`npm ls --all` 和 `npm run verify`。切换 `TZ` 为 UTC、Asia/Shanghai 各跑一次 `npm run test:unit`。

- `npm run test:smoke` 使用已构建的包，离线安装后检查 CLI、文件清单、文档链接、工具注册和无本人权限路径。
- `npm run test:e2e` 另启动隔离 Gateway、回环模型和真实 WebChat 客户端。默认读取仓库锁定版宿主，可用 `OPENCLAW_PACKAGE_ROOT` 指向已核实的本机 OpenClaw 包目录。
- [验收场景](interaction-acceptance.md)覆盖旧状态、连续性、额外请求与隐私。回环模型用于验证调用关系，真实 Agent 对话效果需单列。

不要向测试日志写入真实令牌、旧档、会话内容或用户路径。测试不部署到日常工作区。发布前另行检查 `npm audit --omit=dev`、开发依赖告警、锁文件和实际打包内容。
