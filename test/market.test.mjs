import {test} from 'node:test'
import assert from 'node:assert/strict'
import {demo} from '../src/demo.mjs'
import {buildMarketTask} from '../src/analysis-task.mjs'
import {UNIT} from '../src/limits.mjs'

const models = {data: ['a', 'b'].map(id => ({id, 'x-flop': {model_hash: id}}))}
const quote = (modelHash, miner, cents, overrides = {}, facts = {}) => ({
  offer: {modelHash, miner, minEscrow: String(BigInt(cents) * UNIT / 100n),
    expiry: 101, capacityHint: 1, ...overrides},
  onChainFacts: {active: true, ...facts},
})
const sample = (data, previous) => buildMarketTask(models, {data}, 100, {open: 0n}, previous)

test('offline demo reproduces the published comparison', () => {
  assert.deepEqual(demo(), {source: 'offline-demo', offers: [
    {model: 'example/14b', miners: 5, base: 2, max: 4, median: '0.700'},
    {model: 'example/32b', miners: 3, base: 0, max: 2, median: '0.800'},
  ]})
})

test('lowest minimum wins per model and miner, including both budget boundaries', () => {
  const rows = [quote('a', 'x', 90), quote('a', 'x', 65), quote('a', 'y', 80), quote('b', 'x', 81)]
  const task = sample(rows)
  assert.deepEqual(task.data.offers, [
    {model: 'a', miners: 2, base: 1, max: 2, median: '0.725'},
    {model: 'b', miners: 1, base: 0, max: 0, median: '0.810'},
  ])
  assert.equal(sample([...rows].reverse(), task), null)
  assert.ok(sample([...rows, quote('b', 'x', 79)], task))
})

test('ineligible offers cannot turn a single-model sample into a comparison', () => {
  const rows = [
    quote('a', 'x', 50),
    quote('unknown', 'x', 50),
    quote('b', 'x', 50, {expiry: 100}),
    quote('b', 'y', 50, {forward: true}),
    quote('b', 'z', 50, {capacityHint: 0}),
    quote('b', 'u', 50, {}, {active: false}),
    quote('b', 'v', 50, {}, {blacklisted: true}),
    quote('b', 'w', 50, {minEscrow: '-1'}),
  ]
  assert.equal(sample(rows), null)
})
