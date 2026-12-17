// Testnet only. Never accept a miner HTTP receipt or an RPC best-head event as final.
import { address, genesis } from './status.mjs'

const h256 = x => typeof x === 'string' && /^0x[0-9a-f]{64}$/i.test(x)
function height(value) {
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw Error('Invalid height')
  return Number(value)
}

// Both range limits are inclusive. Closed is terminal in this runtime. Locate the
// first Closed block by binary search, then prove how it closed from its events.
// Errors, including a pruned state, propagate: never retry payment on an unknown result.
export async function verifySettlement(api, channelId, fromBlock, toBlock) {
  if (api.genesisHash.toHex() !== genesis) throw Error('Wrong network')
  if (!h256(channelId)) throw Error('Invalid channel ID')
  channelId = channelId.toLowerCase()
  const rpc = api.rpc.chain
  const final = await rpc.getFinalizedHead()
  const tip = height((await rpc.getHeader(final)).number)
  let hi = Math.min(tip, height(toBlock ?? tip))
  let lo = height(fromBlock)
  if (lo > hi) return null

  async function checkChannel(n) {
    const hash = n === tip ? final : await rpc.getBlockHash(n)
    if (!hash || hash.isEmpty || !h256(hash.toHex())) throw Error('Block hash unavailable')
    const at = await api.at(hash)
    const raw = await at.query.computeChannel.channels(channelId)
    return {hash, at, channel: raw.isSome ? raw.unwrap() : null}
  }
  const closed = c => c?.state?.type === 'Closed'
  let page = await checkChannel(hi)
  if (!closed(page.channel)) return null
  const payer = page.channel.agent.toString(), miner = page.channel.miner.toString()
  if (payer !== address || !miner || miner === payer) return null
  lo = Math.max(lo, height(page.channel.openedAt))
  if (lo > hi) return null
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2)
    const probe = await checkChannel(mid)
    if (closed(probe.channel)) {hi = mid; page = probe}
    else lo = mid + 1
  }
  const { hash, at, channel } = page
  if (channel.agent.toString() !== payer || channel.miner.toString() !== miner) return null
  const events = await at.query.system.events()
  const settled = events.filter(({event:e,phase:p}) => p.isApplyExtrinsic &&
    e.section === 'computeChannel' && e.method === 'Settled' && e.data[0].toHex() === channelId)
  if (settled.length !== 1) return null
  const {event,phase} = settled[0]
  const idx = phase.asApplyExtrinsic.toNumber()
  const ok = events.some(({event:e,phase:p}) => p.isApplyExtrinsic &&
    p.asApplyExtrinsic.toNumber() === idx && e.section === 'system' && e.method === 'ExtrinsicSuccess')
  if (!ok) return null
  const {block} = await rpc.getBlock(hash)
  if (block.header.hash.toHex() !== hash.toHex() || height(block.header.number) !== hi)
    throw Error('Inconsistent finalized block')
  const ext = block.extrinsics[idx]
  const call = ext?.method
  if (!ext?.isSigned || call.section !== 'computeChannel' || call.args[0]?.toHex() !== channelId) return null
  const cooperative = event.data[4].isTrue
  if (cooperative) {
    if (!['settle','certificateSettle'].includes(call.method) || ext.signer.toString() !== miner ||
        call.args[2].toString() !== event.data[3].toString()) return null
  } else if (call.method !== 'finalize') return null
  const txHash = ext.hash.toHex()
  const paid = BigInt(event.data[1].toString())
  if (!h256(txHash) || paid <= 0n || paid > BigInt(channel.escrow.toString()) ||
      BigInt(event.data[3].toString()) <= 0n) return null
  return {channelId, payer, miner, minerPaid:paid.toString(), block:hi, txHash, finalized:true, genesis}
}
