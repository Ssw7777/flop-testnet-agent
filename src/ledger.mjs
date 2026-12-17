import {address,genesis} from './status.mjs'
import {UNIT,target,reserveFloor,validDebit} from './limits.mjs'
import {validFailure} from './open-result.mjs'
import {validRecovery} from './refund-policy.mjs'
import {canBuy} from './network-policy.mjs'
const hash=x=>/^0x[0-9a-f]{64}$/.test(x)
export function need(ok,code='CHECK_LEDGER'){if(!ok)throw Error(code)}
export function initial(s){
  need(address&&!s.frozen&&!s.reserved,'CHECK_ACCOUNT')
  return {version:1,address,genesis,base:{block:s.height,free:String(s.free),nonce:s.nonce,voucher:String(s.voucher)},
    lastGrant:s.height,expectedFree:String(s.free),expectedNonce:s.nonce,expectedVoucher:String(s.voucher),
    history:[],current:null,grants:[]}
}
export function matchWallet(d,s){
  need(!s.reserved&&!s.frozen&&s.free===BigInt(d.expectedFree)&&s.nonce===d.expectedNonce&&
    s.voucher===BigInt(d.expectedVoucher),'CHECK_WALLET')
}
export const backlog=d=>d.history.filter(a=>a.stage==='settled'&&a.proof.block>d.lastGrant)
export function audit(d){
  need(address&&d.version===1&&d.address===address&&d.genesis===genesis&&d.history.length<=30)
  let {nonce,block,free,voucher}=d.base,grant=block,idx=0,paid=[]
  const seen=new Set()
  const remember=x=>{need(!seen.has(x));seen.add(x)}
  for(let i=0;i<=d.history.length;i++){
    const g=d.grants[idx]
    if(g&&g.after===i){
      need(g.status==='confirmed'&&hash(g.txHash)&&g.previous===grant&&Number.isSafeInteger(g.block)&&g.block>block)
      need(BigInt(g.amount)>=2n&&BigInt(g.amount)<=100n&&paid.length&&
        JSON.stringify(paid)===JSON.stringify(g.settlements))
      remember(g.txHash)
      free=String(BigInt(free)+BigInt(g.amount)*UNIT)
      grant=block=g.block
      idx++
      paid=[]
    }
    const a=d.history[i]??d.current
    if(!a)break
    need(a.shared&&hash(a.channelId)&&a.miner!==address&&a.nonce===nonce&&a.voucherBefore===voucher&&
      a.freeBefore===free&&/^[a-f0-9]{64}$/.test(a.task.key))
    remember(a.task.key)
    remember(a.channelId)
    if(i===d.history.length){
      need(i<30&&['opening','opened','verify'].includes(a.stage))
      break
    }
    if(a.stage==='settled'){
      const p=a.proof
      need(p.finalized===true&&p.payer===address&&p.genesis===genesis&&p.channelId===a.channelId&&
        p.miner===a.miner&&hash(p.txHash)&&hash(a.openTx)&&BigInt(p.minerPaid)>0n&&BigInt(p.minerPaid)<=BigInt(a.escrow)&&
        validDebit(a,BigInt(a.balanceAfter))&&BigInt(a.voucherAfter)>=BigInt(voucher))
      remember(a.openTx)
      remember(p.txHash)
      paid.push(p.txHash)
    }else if(a.stage==='refunded'){
      need(validRecovery(a))
      remember(a.openTx)
      remember(a.refund.txHash)
      if(a.refund.self)nonce++
    }else{
      need(a.stage==='openFailed'&&validFailure(a))
      remember(a.failure.txHash)
    }
    const end=(a.proof??a.refund??a.failure).block
    need(Number.isSafeInteger(end)&&end>block&&BigInt(a.balanceAfter)>=reserveFloor)
    block=end
    nonce++
    free=a.balanceAfter
    voucher=a.voucherAfter
  }
  need(idx===d.grants.length&&d.lastGrant===grant&&d.expectedNonce===nonce&&d.expectedFree===free&&d.expectedVoucher===voucher)
  return d
}
export function bookSettlement(d,p,s){
  const a=d.current
  need(a&&!a.timeoutIntent&&s.height>=p.block&&s.nonce===a.nonce+1&&!s.reserved&&!s.frozen&&
    (!a.settleTx||p.txHash===a.settleTx),'CHECK_PROOF')
  const row={...a,stage:'settled',proof:p,balanceAfter:String(s.free),voucherAfter:String(s.voucher)}
  return audit({...d,history:[...d.history,row],current:null,expectedFree:row.balanceAfter,
    expectedNonce:s.nonce,expectedVoucher:row.voucherAfter})
}
export function bookGrant(d,r,s){
  need(!d.current&&s.height>=r.block)
  const g={...r,after:d.history.length,previous:d.lastGrant,settlements:backlog(d).map(a=>a.proof.txHash)}
  const next=audit({...d,lastGrant:g.block,grants:[...d.grants,g],expectedFree:String(s.free)})
  matchWallet(next,s)
  return next
}
export function plan(d,config,j,until,now=Date.now()){
  if(d.current)return 'VERIFY'
  const rows=backlog(d)
  const qualified=rows.some(a=>BigInt(a.proof.minerPaid)>=target)
  const available=canBuy(config)&&config.faucet==='open'&&config.funded
  if(j&&!qualified)throw Error('CHECK_CLAIM')
  if(j&&(!j.definiteRefusal||j.txHash||j.confirmed||j.stop))return 'CLAIM'
  if(qualified&&available&&(!j||j.nextAt<=now))return 'CLAIM'
  if(d.history.length>=until||d.history.length>=30)return qualified?'WAIT_REFILL':'DONE'
  return canBuy(config)?'OPEN':'WAIT_FAUCET'
}
