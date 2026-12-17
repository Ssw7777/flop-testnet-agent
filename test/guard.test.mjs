import {test} from 'node:test'
import assert from 'node:assert/strict'
import {encodeAddress} from '@polkadot/util-crypto'
// Synthetic public keys only. No signer, key files, RPC or local ledger.
process.env.FLOP_ADDRESS=encodeAddress(new Uint8Array(32),42)
const {address,genesis}=await import('../src/status.mjs')
const {amountFor,shareGate,UNIT,floor,ceiling,fitsRefund}=await import('../src/limits.mjs')
const {validAgent}=await import('../src/network-policy.mjs')
const {initial,audit,bookSettlement,bookGrant,backlog,plan,matchWallet}=await import('../src/ledger.mjs')
const {decision}=await import('../src/timeout-flow.mjs')
const {verifySettlement}=await import('../src/verify.mjs')
const hash=n=>'0x'+n.toString(16).padStart(64,'0')
const miner=encodeAddress(new Uint8Array(32).fill(1),42)
const s={free:60n*UNIT,nonce:3,reserved:0n,frozen:0n,voucher:0n,height:100}
const wallet=initial(s)
const config={faucet:'open',ready:true,accepting:true,funded:true}
const low={...config,faucet:'low_balance',funded:false}
const cost={...s,ed:UNIT/100n,open:UNIT/10n,timeout:UNIT/10n,mult:100n*UNIT}
test('reserve includes worst-case recovery and minimum balance',()=>{
  assert.equal(amountFor(0n),floor)
  assert.equal(amountFor(ceiling+1n),null)
  for(const level of [floor,ceiling]){
    const {ok,reserved}=shareGate(cost,level,wallet)
    assert(ok)
    assert(reserved>=30n*UNIT+level+cost.open+cost.ed+14n*UNIT/10n)
    for(const change of [{free:reserved-1n},{mult:cost.mult+1n},{timeout:2n*UNIT},{open:2n*UNIT}])
      assert(!shareGate({...cost,...change},level,wallet).ok)
  }
  assert(!shareGate(cost,floor,{...wallet,current:{}}).ok)
  assert(!shareGate(cost,floor,{...wallet,genesis:hash(0)}).ok)
  assert(fitsRefund(UNIT,UNIT))
  assert(!fitsRefund(14n*UNIT/10n,UNIT))
})
function next(d,i){
  const channelId=hash(i),nonce=d.expectedNonce
  const current={channelId,miner,nonce,shared:true,stage:'opened',task:{key:hash(i+10).slice(2)},openTx:hash(i+20),
    freeBefore:d.expectedFree,voucherBefore:d.expectedVoucher,escrow:String(floor),quotedOpen:String(cost.open),from:101,duration:'90'}
  const p={genesis,channelId,miner,payer:address,block:110+i,txHash:hash(i+30),minerPaid:String(floor*85n/100n),finalized:true}
  const after={...s,height:p.block,nonce:nonce+1,free:BigInt(d.expectedFree)-floor-cost.open,voucher:BigInt(i)}
  return bookSettlement({...d,current},p,after)
}
const first=next(wallet,1),second=next(first,2)
test('one channel and no duplicate submission',()=>{
  assert.equal(plan({...first,current:{}},config,null,2),'VERIFY')
  assert.equal(plan(first,low,null,2),'OPEN')
  assert.equal(plan(first,low,null,1),'WAIT_REFILL')
  assert.equal(plan(first,config,null,2),'CLAIM')
  assert.equal(plan(first,low,{nonce:'1'},2),'CLAIM')
  assert.equal(plan(first,config,{definiteRefusal:true,nextAt:200},2,100),'OPEN')
  assert.equal(plan(first,low,{definiteRefusal:true,txHash:hash(88)},2),'CLAIM')
  assert.equal(plan(wallet,config,null,0),'DONE')
  assert.throws(()=>matchWallet(first,s))
})
test('two receipts, exactly one verified grant',()=>{
  const r={block:120,status:'confirmed',txHash:hash(90),amount:'10'}
  const after={...s,height:121,nonce:5,voucher:2n,free:BigInt(second.expectedFree)+10n*UNIT}
  const d=bookGrant(second,r,after)
  assert.equal(backlog(second).length,2)
  assert.equal(backlog(d).length,0)
  assert.equal(d.grants.length,1)
  assert.equal(d.grants[0].settlements.length,2)
  assert.throws(()=>bookGrant(d,r,after))
  assert.throws(()=>bookGrant(second,r,{...after,free:after.free-1n}))
  for(const edit of [x=>x.history[0].proof.finalized=false,x=>x.history[1].task.key=x.history[0].task.key,
    x=>x.grants[0].amount='20',x=>x.grants[0].settlements.pop(),x=>x.expectedNonce++,x=>x.lastGrant++]){
    const copy=structuredClone(d);edit(copy);assert.throws(()=>audit(copy))
  }
})
test('timeout only after deadline, uncertain channel stops',()=>{
  const row={...first.history[0],stage:'opened',proof:null}
  const c={state:'Open',height:200,end:200,clean:true}
  assert.equal(decision(row,c),'SETTLEMENT_PENDING')
  assert.equal(decision(row,{...c,height:201}),'QUOTE_TIMEOUT')
  assert.equal(decision(row,{...c,height:201,clean:false}),'MANUAL_REVIEW')
  assert.equal(decision(row,{...c,state:'Disputed'}),'MANUAL_REVIEW')
})
test('unknown funding rules fail closed',()=>{
  const a={minimumRefillSpendFlop:'0.425',claimPath:'/v1/testnet/agent-claims',grantFlop:5,
    refillFlop:10,refillSpendMultiplier:2,rolling24HourCapFlop:100}
  assert(validAgent(a))
  assert(!validAgent({...a,rolling24HourCapFlop:1000}))
})
test('foreign genesis cannot produce a settlement',async()=>{
  await assert.rejects(verifySettlement({genesisHash:{toHex:()=>hash(1)}},hash(2),1,2),/Wrong network/)
})
