import {spec} from './network-policy.mjs'
// Read finalized blocks only. The signer is never loaded by reconciliation.
import {decodeAddress} from '@polkadot/util-crypto'
import {channelIdV1} from '../node_modules/@flop-labs/sdk/dist/compute-channel/transcript.js'
import {address,genesis} from './status.mjs'
import {openFeeCap,floor,ceiling} from './limits.mjs'
const asset='0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee'
const ensure=ok=>{if(!ok)throw Error('CHECK_OPEN_RESULT')}
const hash=x=>typeof x==='string'&&/^0x[0-9a-f]{64}$/.test(x)
const channel=(miner,n)=>'0x'+Buffer.from(channelIdV1(Buffer.from(genesis.slice(2),'hex'),decodeAddress(address),decodeAddress(miner),BigInt(n))).toString('hex')
export function validFailure(a){
 const f=a?.failure
 if(!f||a.stage!=='openFailed'||a.shared!==true||a.openTx||a.proof||a.grant||a.refund||a.timeoutIntent||a.settleTx||a.reply||
    f.reason!=='OfferNonceUsed'||f.genesis!==genesis||f.payer!==address||f.finalized!==true||!hash(f.txHash)||!hash(f.blockHash)||
    f.nonce!==a.nonce||!Number.isSafeInteger(f.index)||f.index<0||!Number.isSafeInteger(a.from)||!Number.isSafeInteger(f.block)||
    f.block<=a.from||a.miner===address||a.channelId!==channel(a.miner,f.offerNonce)||
    a.voucherBefore!==a.voucherAfter||!/^[0-9a-f]{64}$/.test(a.task?.key))return false
 return BigInt(a.escrow)>=floor&&BigInt(a.escrow)<=ceiling&&BigInt(a.quotedOpen)>0n&&BigInt(a.quotedOpen)<=openFeeCap&&
   BigInt(f.fee)>0n&&BigInt(f.fee)<=openFeeCap&&BigInt(a.freeBefore)-BigInt(a.balanceAfter)===BigInt(f.fee)
}
export async function resolveOpening(api,d){
 const a=d.current
 ensure(d.address===address&&d.genesis===genesis&&api.genesisHash.toHex()===genesis&&
   a?.shared&&['opening','review'].includes(a.stage)&&!a.openTx&&!a.proof&&!a.timeoutIntent&&
   a.nonce===d.expectedNonce&&a.freeBefore===d.expectedFree&&a.voucherBefore===d.expectedVoucher&&
   hash(a.channelId)&&a.miner!==address&&Number.isSafeInteger(a.from))
 const tip=await api.rpc.chain.getFinalizedHead(),at=await api.at(tip)
 const [head,acc,credit,raw]=await Promise.all([api.rpc.chain.getHeader(tip),at.query.system.account(address),
   at.query.assets.account(asset,address),at.query.computeChannel.channels(a.channelId)])
 ensure(at.runtimeVersion.specVersion.toNumber()===spec&&acc.data.reserved.isZero()&&acc.data.frozen.isZero())
 let hi=head.number.toNumber(),lo=a.from
 if(hi<lo)return {state:'WAIT_OPEN_FINALITY'}
 if(acc.nonce.toNumber()===a.nonce){
   ensure(raw.isNone&&acc.data.free.toString()===a.freeBefore)
   return {state:hi>lo+128?'CHECK_UNCONFIRMED_OPEN':'WAIT_OPEN_FINALITY'}
 }
 ensure(acc.nonce.toNumber()===a.nonce+1)
 const get=async n=>api.query.system.account.at(await api.rpc.chain.getBlockHash(n),address)
 while(hi-lo>1){
   const mid=Math.floor((lo+hi)/2)
   if((await get(mid)).nonce.toNumber()>a.nonce)hi=mid;else lo=mid
 }
 const h=await api.rpc.chain.getBlockHash(hi)
 const [pre,post,{block},ev]=await Promise.all([get(hi-1),get(hi),api.rpc.chain.getBlock(h),api.query.system.events.at(h)])
 ensure(block.header.hash.eq(h)&&block.header.number.toNumber()===hi&&pre.nonce.toNumber()===a.nonce&&
   pre.data.free.toString()===a.freeBefore&&post.nonce.toNumber()===a.nonce+1)
 const index=block.extrinsics.findIndex(x=>x.isSigned&&x.signer.toString()===address&&x.nonce.toNumber()===a.nonce)
 const tx=block.extrinsics[index],call=tx?.method,offer=call?.args[0]
 ensure(call?.section==='computeChannel'&&['openChannelWithProfiledOffer','openChannelWithOffer'].includes(call.method)&&
   offer.miner.toString()===a.miner&&call.args[5].toString()===a.escrow&&channel(a.miner,offer.nonce.toString())===a.channelId)
 const events=ev.filter(x=>x.phase.isApplyExtrinsic&&x.phase.asApplyExtrinsic.toNumber()===index).map(x=>x.event)
 const fees=events.filter(e=>api.events.transactionPayment.TransactionFeePaid.is(e)&&e.data[0].toString()===address)
 const failed=events.filter(e=>api.events.system.ExtrinsicFailed.is(e))
 const success=events.some(e=>api.events.system.ExtrinsicSuccess.is(e))
 const opened=events.filter(e=>api.events.computeChannel.ChannelOpened.is(e))
 ensure(fees.length===1)
 const fee=fees[0].data[1].toBigInt(),txHash=tx.hash.toHex()
 ensure(fee>0n&&fee<=openFeeCap)
 if(success){
   ensure(!failed.length&&opened.length===1&&opened[0].data[0].toHex()===a.channelId&&raw.isSome&&
     raw.unwrap().agent.toString()===address&&raw.unwrap().miner.toString()===a.miner&&raw.unwrap().escrow.toString()===a.escrow)
   return {state:'OPEN_RECOVERED',next:{...d,current:{...a,stage:'opened',openTx:txHash}}}
 }
 ensure(failed.length===1&&failed[0].data[0].isModule&&opened.length===0&&raw.isNone&&
   pre.data.free.toBigInt()-post.data.free.toBigInt()===fee&&post.data.free.eq(acc.data.free)&&
   (credit.isSome?credit.unwrap().balance.toString():'0')===a.voucherBefore)
 const err=api.registry.findMetaError(failed[0].data[0].asModule)
 ensure(err.section==='computeChannel'&&err.name==='OfferNonceUsed')
 const failure={genesis,payer:address,nonce:a.nonce,offerNonce:offer.nonce.toString(),block:hi,blockHash:h.toHex(),
   index,txHash,reason:err.name,fee:String(fee),finalized:true}
 const done={...a,stage:'openFailed',failure,balanceAfter:acc.data.free.toString(),voucherAfter:a.voucherBefore}
 ensure(validFailure(done))
 return {state:'OFFER_TAKEN',next:{...d,current:null,history:[...d.history,done],expectedFree:done.balanceAfter,expectedNonce:a.nonce+1}}
}
