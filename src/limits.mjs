import {address,genesis} from './status.mjs'
export const UNIT=10n**18n, feeCap=14n*UNIT/10n, target=425n*UNIT/1000n
export const reserveFloor=30n*UNIT
export const floor=65n*UNIT/100n, ceiling=8n*UNIT/10n
export const feeLimit=100n*UNIT,openFeeCap=120n*UNIT/100n
// Only an initialized Testnet ledger can authorize a quote.
export function openingLimit(d){
  return address&&d?.address===address&&d.genesis===genesis?feeLimit:0n
}
export const minimumMargin=UNIT/20n
// Normally 0.65, allow 0.05 on top of a higher miner
// minimum, always bounded by the signed offer, available funds and 0.80.
export function amountFor(minimum,cap=ceiling){
  if(typeof minimum!=='bigint'||minimum<0n||minimum>ceiling||cap<floor||minimum>cap)return null
  const next=minimum+minimumMargin
  const wanted=next>floor?next:floor
  const limit=cap<ceiling?cap:ceiling
  return wanted>limit?limit:wanted
}
export function shareGate({free,ed,open,timeout,mult},escrow=floor,d){
  const mark=(open*3n+1n)/2n
  const cushion=mark>minimumMargin?mark:minimumMargin
  const openingBudget=reserveFloor+escrow+ed+cushion
  const buffer=(timeout*115n+99n)/100n
  const openReserve=mark>openFeeCap?mark:openFeeCap
  const recoveryCost=ed+openReserve+(buffer>feeCap?buffer:feeCap)
  // Reserve for both a higher open fee and the timeout, never for an expected grant.
  const overhead=reserveFloor+(recoveryCost>ed+cushion?recoveryCost:ed+cushion)
  const cap=free-overhead<ceiling?free-overhead:ceiling
  const reserved=escrow+overhead
  const ok=!d?.current&&mult>0n&&mult<=openingLimit(d)&&open>0n&&open<=openFeeCap&&timeout>0n&&timeout<=feeCap&&ed>0n&&escrow>=floor&&escrow<=ceiling&&free>=reserved
  return {openingBudget,reserved,extra:0n,cap,ok}
}
export function validDebit(a,after){
  const cost=BigInt(a.freeBefore)-after
  if(!a.shared)return false
  const escrow=BigInt(a.escrow),opening=BigInt(a.quotedOpen)
  return escrow>=floor&&escrow<=ceiling&&opening>0n&&cost>0n&&cost<=escrow+(opening*3n+1n)/2n
}
export const fitsRefund=(fee,mult)=>fee>0n&&fee*103n<=feeCap*100n&&mult>0n&&mult<=feeLimit
