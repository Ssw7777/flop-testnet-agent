import {address,genesis} from './status.mjs'
import {floor as escrow,feeCap,UNIT,fitsRefund} from './limits.mjs'
export {fitsRefund}
const hash=x=>typeof x==='string'&&/^0x[0-9a-f]{64}$/.test(x)
const height=x=>Number.isSafeInteger(x)&&x>0
export function knownOpen(a){
  return a?.shared===true&&hash(a.channelId)&&hash(a.openTx)&&
    height(a.from)&&Number.isSafeInteger(a.nonce)&&a.nonce>=0&&
    /^[1-9]\d{0,9}$/.test(a.duration)&&/^5[1-9A-HJ-NP-Za-km-z]{47}$/.test(a.miner)&&
    a.miner!==address&&/^[a-f0-9]{64}$/.test(a.task?.key)&&
    BigInt(a.escrow)>=escrow&&BigInt(a.escrow)<=8n*UNIT/10n&&
    BigInt(a.quotedOpen)>0n&&BigInt(a.quotedOpen)<=12n*UNIT/10n&&
    !a.settleTx&&!a.proof&&!a.grant&&!a.reply
}
export function intentMatches(a,i,end){
  return !!i&&i.address===address&&i.genesis===genesis&&i.channelId===a.channelId&&
    i.openTx===a.openTx&&hash(i.txHash)&&i.nonce===a.nonce+1&&height(i.height)&&i.height>end&&
    i.deadline===end&&i.period===32&&fitsRefund(BigInt(i.quote),BigInt(i.mult))
}
export function validRecovery(a){
  const r=a?.refund
  if(!knownOpen(a)||a.stage!=='refunded'||!r||r.to!==address||r.genesis!==genesis||
    r.finalized!==true||r.channelId!==a.channelId||r.amount!==a.escrow||
    !height(r.openBlock)||r.openBlock<=a.from||!height(r.openedAt)||r.openedAt>r.openBlock||
    !height(r.block)||r.block<=r.openBlock||r.block<=r.openedAt+Number(a.duration)||
    !Number.isSafeInteger(r.index)||r.index<0||!hash(r.blockHash)||!hash(r.txHash))return false
  const cost=BigInt(r.fee),opening=BigInt(r.openFee),i=a.timeoutIntent
  if(r.self===true){
    if(!intentMatches(a,i,r.openedAt+Number(a.duration))||i.txHash!==r.txHash||
      r.block<=i.height||r.block>=i.height+i.period||cost<=0n||cost>feeCap)return false
  }else if(r.self!==false||i||cost!==0n)return false
  return opening>0n&&opening<=12n*UNIT/10n&&a.voucherBefore===a.voucherAfter&&
    BigInt(a.balanceAfter)===BigInt(a.freeBefore)-opening-cost
}
