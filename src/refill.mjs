// Called only with a settlement verified against the finalized chain by verifySettlement.
import { claimTestnetAgentFunds } from '@flop-labs/sdk'
import {createHash} from 'node:crypto'
import {local,withKey} from './store.mjs'
import { readFileSync, writeFileSync, existsSync, renameSync, unlinkSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { address, genesis, faucet, get } from './status.mjs'
export const deferred=j=>j?.definiteRefusal===true&&!j.txHash&&!j.confirmed&&!j.stop
import {validAgent,availability} from './network-policy.mjs'

const unit = 10n ** 18n
const threshold = 425000000000000000n
const hashOK = s => typeof s === 'string' && /^0x[0-9a-f]{64}$/i.test(s)
const blocked = reason => ({status:'blocked', reason})
const pending = reason => ({status:'pending', reason})
// Fingerprint of the public Testnet faucet signer, not a user account.
const trusted=s=>typeof s==='string'&&createHash('sha256').update(s).digest('hex')==='d12b6b7ab3696b791227ac169aa5f1bb052fb81743d68d08c01d7d51c8fefb31'
const rolePath = '/v1/testnet/agent-claims'


// Expose no general wallet signer. The one valid message has no opaque inputs.
async function signClaim(message, nonce) {
  const expected = Buffer.from(['flop-faucet-agent/v1', genesis, address, nonce].join('|'))
  if (!Buffer.from(message).equals(expected)) throw Error('unexpected claim text')
  return withKey(key=>key.sign(expected))
}

async function head(api) {
  const hash = await api.rpc.chain.getFinalizedHead()
  const header = await api.rpc.chain.getHeader(hash)
  return header.number.toNumber()
}
async function free(api, block) {
  const hash = await api.rpc.chain.getBlockHash(block)
  const at = await api.at(hash)
  return (await at.query.system.account(address)).data.free.toBigInt()
}

// A balance change is a locator only. Verify the actual finalized transaction
// and its successful matching Transfer event, including batch transfers.
async function reconcile(api, state, save) {
  const amount = BigInt(state.amount) * unit
  const target = BigInt(state.before) + amount
  let lo = state.start, hi
  for (let n = 0; n < 4; n++) {
    if (n) await wait(5000)
    hi = await head(api)
    if (hi > lo && await free(api,hi) >= target) break
    if (n === 3) return pending('awaiting_finalized_refill')
  }
  // Bounded logarithmic lookup, independent of the interval between runs.
  while (hi-lo > 1) {
    const mid = Math.floor((hi+lo)/2)
    if (await free(api,mid) >= target) hi = mid
    else lo = mid
  }
  const hash = await api.rpc.chain.getBlockHash(hi)
  const [block, at] = await Promise.all([api.rpc.chain.getBlock(hash),api.at(hash)])
  const idx = block.block.extrinsics.findIndex(tx => tx.hash.toHex() === state.txHash)
  if (idx < 0) return blocked('refill_transaction_not_matched')
  const events = (await at.query.system.events())
    .filter(e => e.phase.isApplyExtrinsic && e.phase.asApplyExtrinsic.toNumber() === idx)
    .map(e => e.event)
  const grants = events.filter(e => api.events.balances.Transfer.is(e)
    && trusted(e.data[0].toString()) && e.data[1].toString() === address)
  if (!events.some(e=>api.events.system.ExtrinsicSuccess.is(e)) || grants.length !== 1 ||
      grants[0].data[2].toBigInt() !== amount) return blocked('refill_transfer_not_matched')
  const confirmed = {status:'confirmed',amount:String(state.amount),txHash:state.txHash,block:hi}
  save({...state,confirmed,blockHash:hash.toHex()})
  return confirmed
}

export async function refill(api, proof, previousBlock, active=()=>false, expectedFree) {
  if (!Number.isSafeInteger(previousBlock) || previousBlock <= 0 ||
      proof?.finalized !== true || proof.payer !== address ||
      typeof proof.miner !== 'string' || !proof.miner || proof.miner === address ||
      !hashOK(proof.channelId) || !hashOK(proof.txHash) ||
      !Number.isSafeInteger(proof.block) || proof.block <= previousBlock ||
      typeof proof.minerPaid !== 'string' || !/^\d{1,39}$/.test(proof.minerPaid) ||
      BigInt(proof.minerPaid) < threshold) return blocked('no_qualifying_settlement')
  if (api?.genesisHash?.toHex() !== genesis) return blocked('network_mismatch')
  const record = local('refill-'+previousBlock+'.json')
  const tmp = record+'.tmp'
  const lock = local('refill.lock')
  function save(state) {
    writeFileSync(tmp,JSON.stringify(state,null,2),{flush:true})
    renameSync(tmp,record)
  }
  try { writeFileSync(lock,String(process.pid),{flag:'wx'}) }
  catch { return blocked('refill_lock_check_existing_run') }
  try {
    const old = existsSync(record) ? JSON.parse(readFileSync(record,'utf8')) : null
    if (old && (old.address !== address || old.genesis !== genesis ||
        old.previousBlock !== previousBlock || old.channelId !== proof.channelId ||
        old.settlement !== proof.txHash || !/^[1-9]\d{0,18}$/.test(old.nonce)))
      return blocked('reconcile_original_claim_first')
    if (old?.confirmed) return old.confirmed
    if (old?.stop) return blocked(old.stop)
    if (old?.txHash) return await reconcile(api,old,save)
    if (old?.nextAt > Date.now()) return pending('retry_after_'+new Date(old.nextAt).toISOString())
    const [network, limits, height] = await Promise.all([get(faucet+'/chain'),get(faucet+'/limits'),head(api)])
    const f = limits.faucet, a = f?.agent
    if (height < proof.block || network.network !== 'testnet' || network.genesisHash !== genesis ||
        limits.network !== 'testnet' || limits.claimService?.genesisHash !== genesis ||
        network.decimals !== 18 || !network.asyncClaims || !trusted(f?.signer) ||
        a?.claimPath !== rolePath || !validAgent(a))
      return blocked('network_or_rules_changed')
    if (!availability(limits).ready ||
        f.funded!==true || f.status !== 'open' || !a.queue?.accepting) return pending('faucet_unavailable')
    if (!active()) return pending('inactive')
    const retryUncertain=old&&!deferred(old)
    const state = retryUncertain ? old : {
      address,genesis,previousBlock,channelId:proof.channelId,settlement:proof.txHash,
      nonce:old?.nonce??String(Date.now()),start:height,before:String(await free(api,height))
    }
    if (expectedFree!==undefined && state.before!==expectedFree) return blocked('claim_baseline_changed')
    if (!active()) return pending('inactive')
    // Persist before transport so a lost reply can only reuse this nonce.
    state.nextAt = Date.now()+120000
    save(state)
    const result = await claimTestnetAgentFunds(address,{
      endpoint:faucet,nonce:state.nonce,timeout:90000,retryBusy:true,
      sign:message=>{
        if(!active())throw Error('inactive')
        return signClaim(message,state.nonce)
      }
    })
    if (result.success && hashOK(result.txHash) && Number.isSafeInteger(result.amount)
        && result.amount >= 2 && result.amount <= 100) {
      Object.assign(state,{txHash:result.txHash,amount:String(result.amount)})
      save(state)
      return await reconcile(api,state,save)
    }
    const reason = /^[a-z0-9_]{1,64}$/.test(result.reason??'') ? result.reason : 'check_refill_response'
    state.nextAt = Math.max(Date.now()+1000*Math.max(60,result.retryAfterSeconds||0),
      Date.parse(result.nextEligibleAt)||0,Date.parse(result.nextFreeAt)||0)
    state.reason = reason
    state.definiteRefusal = !retryUncertain && result.outcome==='refused' &&
      (reason==='faucet_busy'&&result.queue==='busy'||['agent_daily_cap','daily_cap','signing_held','low_balance','agent_spend_missing'].includes(reason))
    if (result.outcome === 'unknown' || (!result.success &&
       ((reason === 'faucet_busy' && result.queue === 'busy') ||
        (result.status===429 && result.action!=='report_to_operator' && Number(result.retryAfterSeconds)>0) ||
        ['agent_daily_cap','daily_cap','signing_held','low_balance','agent_spend_missing'].includes(reason)))) {
      save(state)
      return pending(reason)
    }
    // Never rotate a nonce automatically on a failed or unclear transfer.
    save({...state,stop:reason})
    return blocked(reason)
  } catch {
    return pending('refill_recheck_same_nonce')
  } finally { unlinkSync(lock) }
}
