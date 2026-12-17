# Contributing

[Overview](README.en.md) · [操作手册](docs/OPERATIONS.md) · [安全与隐私](SECURITY.md)

Use Node.js 24 and pnpm 11. Leave wallet environment variables unset. The test suite uses synthetic fixtures and requires no RPC endpoint or signer.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
node src/cli.mjs demo
git diff --check
```

## Where to make a change

| Area | Entry points | Invariant |
| :--- | :--- | :--- |
| Quote sampling | [analysis-task](src/analysis-task.mjs), [demo](src/demo.mjs) | Retain the lowest minimum per miner and model |
| Offer execution | [candidate](src/candidate.mjs), [orders](src/orders.mjs), [limits](src/limits.mjs) | Recheck the signed offer and fee limits before submission |
| Reconciliation | [ledger](src/ledger.mjs), [verify](src/verify.mjs), [open-result](src/open-result.mjs) | Resolve an uncertain submission before another payment |
| Recovery | [timeout-flow](src/timeout-flow.mjs), [refill](src/refill.mjs) | Account for refunds and faucet credits separately |
| Local state | [store](src/store.mjs), [cli](src/cli.mjs) | Preserve stop markers and single-writer locking |

## Before opening a pull request

1. Describe the behavior and include a reproducible test using synthetic data. For spending changes, cover refusal and interrupted execution as well as success.
2. Update both overview pages when the command interface or demo changes. Explain any changes to network pins and dependency versions.
3. Review the staged file list and diff. The repository uses an explicit allowlist. Never force-add wallet files, local ledgers, service URLs with credentials, screenshots or raw logs.

For a public bug report, include the command name, Node.js version, sanitized error code, expected result and a minimal synthetic example. Follow the [security policy](SECURITY.md) for sensitive issues.
