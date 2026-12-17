import {spec} from './network-policy.mjs'
// Only called for the existing channel of a locked, supervised Testnet worker.
// Never authorize a new opening or a faucet request from a refund.
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {address,genesis} from './status.mjs'
import {local,withKey} from './store.mjs'
import {knownOpen,fitsRefund,intentMatches,validRecovery} from './refund-policy.mjs'
import {openFeeCap,reserveFloor} from './limits.mjs'
const asset='0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee'
const path=local
const need=(v,s='CHECK_REFUND')=>{if(!v)throw Error(s)}
const phase=(ev,i)=>ev.filter(x=>x.phase.isApplyExtrinsic&&x.phase.asApplyExtrinsic.toNumber()===i).map(x=>x.event)
const atBlock=async(api,height)=>{
  const hash=await api.rpc.chain.getBlockHash(height),at=await api.at(hash)
  const [ev,b]=await Promise.all([at.query.system.events(),api.rpc.chain.getBlock(hash)])
  need(b.block.header.hash.eq(hash)&&b.block.header.number.toNumber()===height,'CHECK_BLOCK')
  return {ev,tx:b.block.extrinsics,hash:hash.toHex()}
}
function cost(api,events,who){
  const fees=events.filter(e=>api.events.transactionPayment.TransactionFeePaid.is(e)&&e.data[0].toString()===who)
  need(fees.length===1&&events.some(e=>api.events.system.ExtrinsicSuccess.is(e)),'CHECK_FEE_EVENT')
  return fees[0].data[1].toBigInt()
}
export async function verifyOpen(api,a,s){
  need(s.openBlock>a.from&&s.openBlock<=s.height&&s.openedAt<=s.openBlock,'CHECK_OPEN_HEIGHT')
  const {tx,ev}=await atBlock(api,s.openBlock)
  const index=tx.findIndex(x=>x.hash.toHex()===a.openTx)
  const ext=tx[index],events=phase(ev,index)
  need(ext?.isSigned&&ext.signer.toString()===address&&ext.nonce.toNumber()===a.nonce&&
    ext.method.section==='computeChannel'&&['openChannelWithOffer','openChannelWithProfiledOffer'].includes(ext.method.method)&&
    events.some(e=>api.events.computeChannel.ChannelOpened.is(e)&&e.data[0].toHex()===a.channelId&&
      e.data[1].toString()===address&&e.data[2].toString()===a.miner&&e.data[3].toString()===a.escrow),'CHECK_OPEN_TX')
  const fee=cost(api,events,address)
  need(fee>0n&&fee<=openFeeCap,'CHECK_OPEN_FEE')
  return fee
}
export async function inspect(api,a,h){
  need(api.genesisHash.toHex()===genesis&&api.runtimeVersion.specVersion.toNumber()===spec,'CHAIN_CHANGED')
  const at=await api.at(h)
  const [head,raw,authored,acc,assetBal,tm,m]=await Promise.all([api.rpc.chain.getHeader(h),
    at.query.computeChannel.channels(a.channelId),at.query.computeChannel.channelAuthoredOpenedAt(a.channelId),
    at.query.system.account(address),at.query.assets.account(asset,address),at.query.timestamp.now(),
    at.query.transactionPayment.nextFeeMultiplier()])
  need(at.runtimeVersion.specVersion.toNumber()===spec&&head.hash.eq(h)&&raw.isSome,'CHECK_CHANNEL')
  const c=raw.unwrap()
  need(c.agent.toString()===address&&c.miner.toString()===a.miner&&c.escrow.toString()===a.escrow&&
    c.sla.maxDuration.toString()===a.duration&&acc.data.reserved.isZero()&&acc.data.frozen.isZero(),'CHECK_CHANNEL_IDENTITY')
  const openedAt=c.openedAt.toNumber(),end=openedAt+c.sla.maxDuration.toNumber()
  return {at,h,height:head.number.toNumber(),openedAt,end,openBlock:Number(authored.toString()),state:c.state.type,
    free:acc.data.free.toBigInt(),nonce:acc.nonce.toNumber(),voucher:assetBal.isSome?assetBal.unwrap().balance.toString():'0',
    mult:m.toBigInt(),time:tm.toNumber(),ed:at.consts.balances.existentialDeposit.toBigInt(),
    clean:c.lockedComputeConsumed.toString()==='0'&&c.transcriptRef.isNone&&c.lastAttestedAt.toNumber()===openedAt}
}
export async function refundEvent(api,a,s,openFee){
  let lo=s.openBlock,hi=s.height
  need(s.state==='Closed'&&hi>s.end,'CHECK_CLOSED_CHANNEL')
  while(hi-lo>1){
    const mid=Math.floor((hi+lo)/2)
    const raw=await api.query.computeChannel.channels.at(await api.rpc.chain.getBlockHash(mid),a.channelId)
    if(raw.unwrap().state.type==='Closed')hi=mid;else lo=mid
  }
  const {ev,tx,hash}=await atBlock(api,hi)
  const rs=ev.filter(x=>x.phase.isApplyExtrinsic&&api.events.computeChannel.TimedOutRefunded.is(x.event)&&x.event.data[0].toHex()===a.channelId)
  need(hi>s.end&&rs.length===1&&rs[0].event.data[1].toString()===a.escrow,'CHECK_REFUND_EVENT')
  const index=rs[0].phase.asApplyExtrinsic.toNumber(),events=phase(ev,index),ext=tx[index]
  need(ext?.isSigned&&ext.method.section==='computeChannel'&&ext.method.method==='timeout'&&
    ext.method.args[0].toHex()===a.channelId&&events.some(e=>api.events.system.ExtrinsicSuccess.is(e)),'CHECK_REFUND_TX')
  const self=ext.signer.toString()===address,txHash=ext.hash.toHex()
  need(self?ext.nonce.toNumber()===a.nonce+1&&txHash===a.timeoutIntent?.txHash:!a.timeoutIntent,'CHECK_REFUND_SIGNER')
  const fee=self?cost(api,events,address):0n
  need(s.free===BigInt(a.freeBefore)-openFee-fee&&s.nonce===a.nonce+(self?2:1)&&s.voucher===a.voucherBefore,'CHECK_REFUND_BALANCE')
  return {channelId:a.channelId,genesis,to:address,self,amount:a.escrow,openFee:String(openFee),fee:String(fee),
    openedAt:s.openedAt,openBlock:s.openBlock,block:hi,blockHash:hash,index,txHash,finalized:true}
}
export function decision(a,s){
  if(s.state==='Closed')return 'VERIFY_REFUND'
  if(s.state!=='Open')return 'MANUAL_REVIEW'
  if(a.timeoutIntent){
    need(intentMatches(a,a.timeoutIntent,s.end),'CHECK_REFUND_INTENT')
    return s.height<a.timeoutIntent.height+a.timeoutIntent.period?'REFUND_PENDING':'CHECK_REFUND_UNCONFIRMED'
  }
  if(s.height<=s.end)return 'SETTLEMENT_PENDING'
  return s.clean&&a.stage==='opened'&&knownOpen(a)?'QUOTE_TIMEOUT':'MANUAL_REVIEW'
}
async function quote(s,ext){
  const bytes=ext.toU8a()
  return (await s.at.call.transactionPaymentApi.queryInfo(bytes,bytes.length)).partialFee.toBigInt()
}
async function clearForTimeout(a,s,openFee){
  need(decision(a,s)==='QUOTE_TIMEOUT'&&s.free===BigInt(a.freeBefore)-BigInt(a.escrow)-openFee&&
    s.voucher===a.voucherBefore&&s.nonce===a.nonce+1,'CHECK_ESCROW')
  const q=s.at.query.computeChannel
  const checks=await Promise.all([q.disputes(a.channelId),q.settledTurnIndices(a.channelId),q.sessionEvidenceRegistrations(a.channelId)])
  need(checks.every(x=>x.isNone||x.isEmpty),'CHECK_CHANNEL_EVIDENCE')
}
export async function recover(api,d,save,active,finalizedHash){
  const a=d.current
  const s=await inspect(api,a,finalizedHash)
  const action=decision(a,s)
  if(!['QUOTE_TIMEOUT','VERIFY_REFUND'].includes(action))return action
  need(a.stage==='opened'&&knownOpen(a)&&d.history.length<30&&
    d.expectedFree===a.freeBefore&&a.nonce===d.expectedNonce&&d.expectedVoucher===a.voucherBefore&&
    !d.history.some(x=>x.channelId===a.channelId||x.openTx===a.openTx||x.task.key===a.task.key||
      x.stage==='refunded'&&x.miner===a.miner),'CHECK_ACTIVE_CHANNEL')

  const openFee=await verifyOpen(api,a,s)
  if(action==='VERIFY_REFUND'){
    const refund=await refundEvent(api,a,s,openFee)
    const done={...a,stage:'refunded',refund,balanceAfter:String(s.free),voucherAfter:s.voucher}
    need(validRecovery(done),'CHECK_REFUND_RECEIPT')
    const next={...d,expectedFree:String(s.free),expectedNonce:s.nonce,current:null,history:[...d.history,done]}

    Object.assign(d,next);save()
    return 'REFUND_CONFIRMED'
  }
  const journal=path('timeout-'+a.channelId+'.json')
  const ensure=()=>{
    need(active()&&!existsSync(journal)&&
      JSON.stringify(JSON.parse(readFileSync(local('ledger.json'),'utf8')))===JSON.stringify(d),'CHECK_REFUND_SESSION')
  }
  ensure()
  await clearForTimeout(a,s,openFee)
  const ext=api.tx.computeChannel.timeout(a.channelId)
  const opt={nonce:s.nonce,tip:0,blockHash:s.h,genesisHash:api.genesisHash,runtimeVersion:api.runtimeVersion,
    era:api.createType('ExtrinsicEra',{current:s.height,period:32})}
  const estimate=await quote(s,api.tx(ext.toU8a()).signFake(address,opt))
  if(!fitsRefund(estimate,s.mult)||s.free<reserveFloor+s.ed+(estimate*103n+99n)/100n||Math.abs(Date.now()-s.time)>35000)return 'WAIT_REFUND_FEE'
  ensure()
  await withKey(key=>ext.sign(key,opt))
  need(ext.isSigned&&ext.signer.toString()===address&&ext.method.section==='computeChannel'&&ext.method.method==='timeout'&&
    ext.method.args[0].toHex()===a.channelId&&ext.nonce.toNumber()===s.nonce&&ext.era.isMortalEra&&ext.tip.toString()==='0','BLOCKED_CALL')
  const best=await inspect(api,a,(await api.rpc.chain.getHeader()).hash)
  if(best.state!=='Open'||best.height<s.height||best.height>=s.height+16||best.end!==s.end||best.openBlock!==s.openBlock)return 'WAIT_REFUND_HEAD'
  await clearForTimeout(a,best,openFee)
  const fee=await quote(best,ext)
  if(!fitsRefund(fee,best.mult)||best.free<reserveFloor+best.ed+(fee*103n+99n)/100n||Math.abs(Date.now()-best.time)>18000)return 'WAIT_REFUND_FEE'
  const intent={channelId:a.channelId,address,genesis,nonce:s.nonce,height:s.height,deadline:s.end,period:32,
    txHash:ext.hash.toHex(),openTx:a.openTx,quote:String(fee),mult:String(best.mult)}
  need(intentMatches(a,intent,s.end),'CHECK_REFUND_INTENT')
  ensure()
  writeFileSync(journal,JSON.stringify(intent),{flag:'wx',flush:true})
  a.timeoutIntent=intent;save()
  need(active(),'CHECK_REFUND_STOP')
  try{
    const sent=await api.rpc.author.submitExtrinsic(ext)
    if(sent.toHex()!==intent.txHash)return 'CHECK_REFUND_HASH'
  }catch{return 'REFUND_PENDING'}
  return 'REFUND_PENDING'
}
