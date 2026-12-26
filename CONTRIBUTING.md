# Contributing to Her

Start with the [architecture](docs/architecture.md) and [test guide](docs/testing-guide.md). The plugin targets OpenClaw `>=2026.12.21`. CI uses Node `24.24.0` and the checked-in npm lockfile.

## Working locally

```sh
npm ci --ignore-scripts
npm ls --all
npm run verify
npm run test:e2e
```

`verify` checks dependency interfaces, runs TypeScript, builds the plugin and runs Jest. The host test packs the existing build, creates a temporary workspace and uses a loopback Gateway and mock model. It needs permission to create links. The sync and release commands change installations or prepare publications. They are separate from these tests.

## Proposing a change

- Describe the behavior, reproduce the problem with a small test and check relevant failure paths. Include both UTC and Asia/Shanghai results for date or scheduling changes.
- Keep the manifest, runtime, setup and doctor behavior aligned. For a data change, explain how existing records and opt-outs survive an upgrade and how to recover.
- For dependency updates, include the lockfile, review any scoped overrides and compare `npm audit --omit=dev` with `npm audit`.
- Share only synthetic data. Follow the [security reporting guide](SECURITY.md) for sensitive issues and the [community guidelines](CODE_OF_CONDUCT.md) in discussions.

## 中文说明

欢迎用中文或英文提交问题或补丁。附上最小复现、预期结果和实际运行的测试。请使用虚构数据，移除私聊、收件人、密钥、工作区路径和真实人设。测试与本机同步、发布彼此独立。
