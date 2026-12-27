# Contributing to Her

Start with the [documentation map](docs/README.md), [architecture](docs/architecture.md) and [test guide](docs/testing-guide.md). The plugin targets OpenClaw `>=2026.12.21`. CI uses Node `24.24.0` and the checked-in npm lockfile.

## Working locally

```sh
npm ci --ignore-scripts
npm ls --all
npm run verify
npm run test:e2e
```

`verify` checks dependency interfaces, runs TypeScript, builds the plugin and runs Jest. The host test packs the existing build, creates a temporary workspace and uses a loopback Gateway and mock model. It needs permission to create links. The sync and release commands change installations or prepare publications. They are separate from these tests.

## Preparing a release

1. Check [upgrade and rollback](docs/install.md#已有安装如何升级) against the [changelog](CHANGELOG.md). Keep the package, manifest and runtime version aligned. Review generated calendars before committing any changes.
2. Run the checks above, both dependency audits and the [interoperability suite](docs/interaction-acceptance.md) when changing shared behavior. Keep the protocol snapshots identical and your inputs synthetic.
3. Run `npm pack --offline --ignore-scripts` after the build. Inspect the file list, record the SHA-256 and source commit, then preview that exact archive with `npm publish ./stella-timeline-plugin-3.0.0.tgz --dry-run --ignore-scripts`. Substitute the current filename on future releases.
4. `npm run release` publishes to npm by default. `npm run release:clawhub` previews a code plugin unless given `--publish`. Both wrappers regenerate holiday data and rebuild. If generated data changes, review the diff and repeat validation. For a frozen archive, use `clawhub package validate --out <outside-repository> .` and `clawhub package publish <archive> --family code-plugin --dry-run` with source metadata. Keep all validation reports outside the release package.

## Keeping public contracts in sync

The [v1 snapshot](docs/protocols/interaction-preferences/v1/README.md) is vendored as a complete directory from the [Zhuang-Yan repository](https://github.com/tower1229/Zhuang-Yan) at the same relative path. Review the upstream changes, replace the complete snapshot, verify `SHA256SUMS.txt` independently and update its pinned digest in `src/integration/documentation.test.ts`. Run `node docs/protocols/interaction-preferences/v1/examples/verify.mjs` and the tests above. Builds and tests must work without a sibling checkout.

Keep greeting-specific policy in [the greeting guide](docs/proactive-greeting.md). Treat profile changes, lifecycle notifications and scene consumption as [separate contracts](docs/tri-component-contract-v2.md). Update both README files and the bundled Skill when behavior changes.

## Proposing a change

- Describe the behavior, reproduce the problem with a small test and check relevant failure paths. Include both UTC and Asia/Shanghai results for date or scheduling changes.
- Keep the manifest, runtime, setup and doctor behavior aligned. For a data change, explain how existing records and opt-outs survive an upgrade and how to recover.
- For dependency updates, include the lockfile, review any scoped overrides and compare `npm audit --omit=dev` with `npm audit`.
- Share only synthetic data. Follow the [security reporting guide](SECURITY.md) for sensitive issues and the [community guidelines](CODE_OF_CONDUCT.md) in discussions.

## 中文说明

欢迎用中文或英文提交问题或补丁。附上最小复现、预期结果和实际运行的测试。请使用虚构数据，移除私聊、收件人、密钥、工作区路径和真实人设。测试与本机同步、发布彼此独立。
