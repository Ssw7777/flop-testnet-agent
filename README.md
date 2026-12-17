<p align="center"><img src="docs/banner.svg" width="100%" alt="FLOP Testnet Agent — Miner discovery, inference and settlement"></p>

<p align="center">
  <b>简体中文</b> · <a href="README.en.md">English</a>　｜　
  <a href="docs/OPERATIONS.md">操作手册</a> · <a href="docs/AGENT.md">AI 助手指南</a> · <a href="SECURITY.md">安全</a> · <a href="CONTRIBUTING.md">参与开发</a>
</p>

**FLOP Testnet Agent** 是一个社区维护的命令行工具。它按模型比较矿工报价，也能用专用测试钱包向独立矿工购买中文比价推理，并从最终确认的区块核对结算、退款和补领到账。

默认只读。只有 `live` 能签名。每个钱包同一时间只处理一个通道。

## 先看一次离线比价

推荐 Node.js 24 和 pnpm 11。安装依赖后，演示无需联网、钱包、GPU 或 API 密钥。

```sh
git clone https://github.com/Ssw7777/flop-testnet-agent.git
cd flop-testnet-agent
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
node src/cli.mjs demo
```

`demo` 用虚构报价运行与实时行情相同的筛选逻辑。它会输出 JSON，下表展示其中的 `offers`。

| 模型 | 去重矿工 | 预算 0.65 内 | 预算 0.80 内 | 最低托管中位数 |
| :--- | ---: | ---: | ---: | ---: |
| `example/14b` | 5 | 2 | 4 | 0.700 FLOP |
| `example/32b` | 3 | 0 | 2 | 0.800 FLOP |

**多留 0.15 FLOP 托管，能多选什么？** 在这组样本中，14B 的候选矿工从 2 个增加到 4 个，32B 也首次有了 2 个候选。表中的金额是矿工要求的最低托管，最终花费还要看结算和手续费。

## 查看实时行情

```sh
node src/cli.mjs status
node src/cli.mjs market
```

- `status` 查看最终区块、费率倍率和水龙头状态。`faucet.matched` 表示规则是否符合本版预期。
- `market` 从最近最多 100 条报价中按模型和矿工去重，保留同一矿工的最低报价，展示矿工数最多的 6 个模型。少于两个模型时返回空列表。

行情查询不会预订报价。其他人可能先成交，签名前仍需验证矿工身份、容量、报价有效期和费用。

## 从查询到结算

| 想做什么 | 入口 | 对账户的影响 |
| :--- | :--- | :--- |
| 检查候选和费用 | `probe` | 仅需公开地址，不签名 |
| 建立对账起点 | `init` | 只写本地账本 |
| 授权一次尝试 | [操作手册](docs/OPERATIONS.md) | `live` 可签名并消耗免费测试币 |
| 阻止后续签名 | `stop` | 持久停机，已提交的交易仍可能上链 |

> [!IMPORTANT]
> **仅限 Testnet。** 本版保留 30 FLOP 底仓，另计托管、最低存活余额和费用。只有少量首领余额时请使用只读模式。不要购买测试币，切勿使用主网钱包。项目未经独立安全审计，公开版尚未用真实钱包验证完整签名流程。

## 进一步阅读

- [操作手册](docs/OPERATIONS.md) 介绍预算算例、签名授权、结算证据和故障排查。
- [AI 助手指南](docs/AGENT.md) 提供只读预检与单次签名两段独立提示词。
- [安全与隐私](SECURITY.md) 说明本地密钥、账本、进程锁和问题报告。
- [参与开发](CONTRIBUTING.md) 介绍代码结构、离线测试和提交要求。

[MIT 许可证](LICENSE) · [FLOP Agent FAQ](https://docs.flop.network/docs/agent-onboarding) · [签名报价指南](https://docs.flop.network/next/docs/send-to-specific-miner)
