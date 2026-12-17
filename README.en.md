<p align="center"><img src="docs/banner.svg" width="100%" alt="FLOP Testnet Agent — Miner discovery, inference and settlement"></p>

<p align="center">
  <a href="README.md">简体中文</a> · <b>English</b>　｜　
  <a href="docs/OPERATIONS.md">Operations (中文)</a> · <a href="SECURITY.md">Security (中文)</a> · <a href="CONTRIBUTING.md">Contributing</a>
</p>

**FLOP Testnet Agent** is a community CLI for comparing miner offers by model. With a dedicated test wallet, it can buy a Chinese-language analysis of public quotes and verify settlement, refunds and faucet credits against finalized blocks.

The default command is read-only. Only `live` can sign. Each wallet processes one channel at a time.

## Try an offline comparison

Use Node.js 24 and pnpm 11. Once dependencies are installed, the demo runs offline without a wallet, GPU or API key.

```sh
git clone https://github.com/Ssw7777/flop-testnet-agent.git
cd flop-testnet-agent
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
node src/cli.mjs demo
```

The demo runs synthetic offers through the same filters as the live market query. The `offers` array in its JSON output contains these figures.

| Model | Unique miners | ≤ 0.65 FLOP | ≤ 0.80 FLOP | Median minimum escrow |
| :--- | ---: | ---: | ---: | ---: |
| `example/14b` | 5 | 2 | 4 | 0.700 FLOP |
| `example/32b` | 3 | 0 | 2 | 0.800 FLOP |

**What does another 0.15 FLOP of escrow buy?** In this sample, the higher budget doubles the number of eligible 14B miners and puts two 32B miners within reach. Actual costs depend on settlement and fees.

## Inspect the network

```sh
node src/cli.mjs status
node src/cli.mjs market
node src/cli.mjs --help
```

- `status` reports finalized height, the fee multiplier and faucet availability. Check `faucet.matched` for compatibility with the pinned policy.
- `market` samples up to 100 offers, retaining each miner’s lowest minimum per model. It shows up to six models by miner count. Fewer than two qualifying models yields an empty list.

A preview does not reserve an offer. The agent rechecks eligibility, capacity, expiry and fees before signing.

## Before signing

| Command | Effect |
| :--- | :--- |
| `probe` | Checks offers and fees using a public `FLOP_ADDRESS` |
| `init` | Creates a local baseline for a dedicated wallet |
| `live --until N` | Authorizes up to N cumulative opening attempts, including previous attempts |
| `stop` | Persists a stop marker. Submitted transactions may still finalize |

> [!IMPORTANT]
> **Testnet only.** The client reserves 30 FLOP plus escrow, the existential deposit and fee buffers. Stay in read-only mode if the starter grant falls short. Never buy test tokens or use a mainnet wallet. This experimental client has no independent security audit. The complete signing flow of this public build has not been tested with a real wallet.

Keep the encrypted keystore, password file and local ledger outside the repository. Never share them with an AI assistant. Use one process on one machine per wallet. Review the [operations guide](docs/OPERATIONS.md) and [security notes](SECURITY.md) in Chinese before opting in.

[MIT License](LICENSE) · [Agent FAQ](https://docs.flop.network/docs/agent-onboarding) · [Signed offers](https://docs.flop.network/next/docs/send-to-specific-miner)
