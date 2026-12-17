import {decodeAddress,cryptoWaitReady} from '@polkadot/util-crypto'
import {runDirectSession} from '@flop-labs/sdk'
import {createDirectSessionRuntime} from '../node_modules/@flop-labs/sdk/dist/compute-channel/direct-session-chain.js'
import {channelIdV1} from '../node_modules/@flop-labs/sdk/dist/compute-channel/transcript.js'
import {ComputeChannelChainClient} from '../node_modules/@flop-labs/sdk/dist/compute-channel/chain.js'
import {FlopChainSubmitter} from '../node_modules/@flop-labs/sdk/dist/compute-channel/flop-submitter.js'
import {address,genesis,snapshot} from './status.mjs'
import {marketTask} from './analysis-task.mjs'
import {floor,ceiling,amountFor,openingLimit,shareGate} from './limits.mjs'
import {active,save,withKey} from './store.mjs'
import {matchWallet} from './ledger.mjs'
const check=(ok,code)=>{if(!ok)throw Error(code)}
const hex=x=>'0x'+Buffer.from(x).toString('hex')
export async function fees(api,s,ledger,escrow=floor,exact){
  const tx=api.tx.computeChannel
  const price=async(fn,args)=>{const a=args??fn.meta.args.map(x=>api.createType(x.type.toString()));if(!args&&a.length>5)a[5]=escrow;return (await fn(...a).paymentInfo(address,{nonce:s.nonce})).partialFee.toBigInt()}
  const [open,timeout]=await Promise.all([exact?price(tx[exact.method],exact.args):price(tx.openChannelWithProfiledOffer),price(tx.timeout)])
  return {open,timeout,...shareGate({...s,open,timeout},escrow,ledger)}
}

export async function order(api,s,ledger,probe=false){
  const previous=ledger.history.at(-1)
  const f=await fees(api,s,ledger)
  const report={openFee:String(f.open),timeoutFee:String(f.timeout),budgetOK:f.ok}
  let escrow=floor
  if(!probe&&!f.ok)return s.free<f.reserved?'WAIT_RESERVE':'WAIT_FEES'
  if(!probe&&previous&&Date.now()-Date.parse(previous.started)<180000)return 'WAIT_INTERVAL'
  const task=await marketTask(s.height,f,previous?.task)
  if(!task||ledger.history.some(x=>x.task.key===task.key))return 'NO_NEW_DATA'

  const {candidate}=await import('./candidate.mjs')
  const skipped=new Set(ledger.history.filter(x=>x.stage==='refunded').map(x=>x.miner))
  const picked=await candidate(api,probe?ceiling:f.cap,!probe,skipped)
  if(!picked)return 'WAIT_MINER'
  const {miner,endpoint,model}=picked
  const offered=picked.offer?.offer??picked.offer
  {
    escrow=amountFor(BigInt(offered.minEscrow),probe?ceiling:f.cap)
    if(!escrow)return 'WAIT_MINER'
    report.escrow=String(escrow)
  }
  check(miner!==address&&endpoint==='https://chat.flop.network/api/miner-session/'+miner&&/^[1-9A-HJ-NP-Za-km-z]{47,49}$/.test(miner)&&offered&&offered.miner===miner&&!offered.forward&&BigInt(offered.minEscrow)<=escrow,'CANDIDATE_MISMATCH')
  await cryptoWaitReady()
  const relayOrigin='https://chat.flop.network'
  const options={api,signer:{address},miner,model,endpoint:relayOrigin,prompt:task.prompt,via:'offer',indexerUrl:'https://mailbox.testnet.flop.network',maxFlop:escrow,maxTokens:384,maxFeeMultiplierRaw:openingLimit(ledger)}
  const rt=await createDirectSessionRuntime(options)
  check(await rt.minerCalibrated(),'CALIBRATION_CHANGED')
  const list=rt.offers.bind(rt)
  rt.offers=async identity=>{
    check(hex(identity.modelHash)===hex(offered.modelHash)&&identity.precision===offered.precision&&hex(identity.measuredRoot)===hex(picked.identity.measuredRoot)&&hex(identity.decodePolicyHash)===hex(picked.identity.decodePolicyHash),'MODEL_MISMATCH')
    return (await list(identity)).filter(({offer:o})=>o.nonce===offered.nonce&&hex(o.enclaveKey)===hex(offered.enclaveKey)&&o.capacityHint>0)
  }
  if(probe){
    const id=await rt.resolveIdentity()
    const available=await rt.offers(id)
    return {state:'READ_ONLY_PROBE',...report,model,validOffers:available.length,modelsCompared:task.data.offers.length}
  }
  check(active()&&f.ok,'NOT_AUTHORIZED')
  const channelId=hex(channelIdV1(api.genesisHash.toU8a(),decodeAddress(address),decodeAddress(miner),BigInt(offered.nonce)))
  // The wallet can submit only the exact open authorized here. No automatic fallback transaction.
  rt.chain=new ComputeChannelChainClient({submit:async(pallet,method,args)=>{
    // Only the separate, journaled recovery path may submit a timeout.
    if(ledger.current&&pallet==='computeChannel'&&method==='timeout')throw Error('WAIT_TIMEOUT_CHECK')
    check(!ledger.current&&pallet==='computeChannel'&&['openChannelWithProfiledOffer','openChannelWithOffer'].includes(method)&&args[5]===escrow&&args[0].miner===miner&&args[0].nonce===offered.nonce&&!args[0].forward&&args[7]==='Standard','BLOCKED_CALL')
    const now=await snapshot(api);matchWallet(ledger,now)
    const fee=await fees(api,now,ledger,escrow,{method,args})
    check(fee.ok&&picked.expiresAt>Date.now()+2500&&BigInt(offered.expiry)>BigInt((await api.rpc.chain.getHeader()).number.toNumber()+4),'WAIT_FRESH_QUOTE')
    check(active()&&now.voucher===s.voucher,'CHECK_SESSION')
    const used=await api.query.computeChannel.usedOfferNonces(miner,offered.nonce)
    check(used.isSome===false&&picked.expiresAt>Date.now()+1800,'WAIT_FRESH_QUOTE')
    return withKey(async signer=>{
      check(active()&&picked.expiresAt>Date.now()+500,'WAIT_FRESH_QUOTE')
      ledger.current={started:new Date().toISOString(),stage:'opening',channelId,miner,model,task,from:now.height,nonce:now.nonce,freeBefore:String(now.free),voucherBefore:String(now.voucher),duration:String(offered.maxDuration),shared:true,escrow:String(escrow),quotedOpen:String(fee.open)}
      save(ledger)
      const result=await new FlopChainSubmitter(api,signer,true).submit(pallet,method,args)
      ledger.current.openTx=result.txHash;ledger.current.stage='opened';save(ledger)
      return result
    })
  }})
  // The SDK signs /session/*, then the fixed official Chat relay routes it to this miner.
  const original=globalThis.fetch
  let result
  try{
    globalThis.fetch=(input,opts)=>{
      const u=new URL(input?.url??input)
      if(u.origin!==relayOrigin)return original(input,opts)
      check(!u.search&&!u.hash&&!u.username&&!u.password&&/^\/session\/[a-z-]+$/.test(u.pathname),'INVALID_RELAY_PATH')
      return original(endpoint+u.pathname,{...opts,credentials:'omit',redirect:'error'})
    }
    result=await runDirectSession(options,rt)
  }finally{globalThis.fetch=original}
  check(ledger.current?.openTx&&hex(result.channelId)===channelId&&result.miner===miner&&result.settlement.cooperative===true,'SESSION_NEEDS_REVIEW')
  ledger.current.reply=String(result.reply).slice(0,4000)
  ledger.current.settleTx=result.settleTx;ledger.current.stage='verify'
  save(ledger)
  return 'VERIFY_SETTLEMENT'
}
