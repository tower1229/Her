# Contributing to Her

Read the [architecture](docs/architecture.md) and [test guide](docs/testing-guide.md). CI uses Node.js 24.24.0 and the pinned OpenClaw version. Use `npm ci --ignore-scripts`, `npm run verify` and `npm run test:e2e` from a clean checkout. Run tests under UTC and Asia/Shanghai for changes involving dates or time.

Use synthetic fixtures and separate storage per test. Describe expected behavior, failure paths and upgrade effects. Add a regression for any change to the tool contracts, permissions, state or prompts. Keep the runtime, manifest, CLI, bundled Skill and both README files aligned. For dependency changes check the lockfile, overrides and development and production audits separately.

Follow the [security reporting guide](SECURITY.md) and [community guidelines](CODE_OF_CONDUCT.md).

欢迎使用中文或英文。请移除真实账号、私聊、密钥、路径和人物资料。测试应与本机同步和发布分开。
