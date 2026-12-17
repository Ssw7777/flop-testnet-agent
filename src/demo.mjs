import {buildMarketTask} from './analysis-task.mjs'
import {UNIT} from './limits.mjs'

// Integer hundredths of a test FLOP. No real miners, quotes or account data.
const samples = [
  ['example/14b', [40, 60, 70, 75, 95]],
  ['example/32b', [72, 80, 93]],
]

export function demo() {
  const models = samples.map(([id]) => ({id, 'x-flop': {model_hash: id}}))
  const feed = samples.flatMap(([modelHash, prices]) =>
    prices.map((price, i) => ({
      offer: {
        modelHash, miner: 'demo-' + i, expiry: 2, capacityHint: 1,
        minEscrow: String(BigInt(price) * UNIT / 100n),
      },
      onChainFacts: {active: true, blacklisted: false},
    }))
  )
  const task = buildMarketTask({data: models}, {data: feed}, 1, {open: 0n})
  return {source: 'offline-demo', offers: task.data.offers}
}
