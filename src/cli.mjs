import metadata from '../package.json' with {type:'json'}
import {demo} from './demo.mjs'
import {ApiPromise,HttpProvider} from '@polkadot/api'
import {setTimeout as delay} from 'node:timers/promises'
import {address,checkAddress,rules,snapshot,units} from './status.mjs'
import {connectRoute} from './rpc-route.mjs'
import {order} from './orders.mjs'
import {marketTask} from './analysis-task.mjs'
import {resolveOpening} from './open-result.mjs'
import {inspect,verifyOpen,recover} from './timeout-flow.mjs'
import {verifySettlement} from './verify.mjs'
import {refill,deferred} from './refill.mjs'
import {target} from './limits.mjs'
import {need,initial,audit,matchWallet,bookSettlement,bookGrant,backlog,plan} from './ledger.mjs'
import {has,read,json,save,active,stop,exclusive} from './store.mjs'

const print=x=>console.log(json(x))
const ledger=()=>has('ledger.json')?audit(read('ledger.json')):null
const journal=d=>'refill-'+d.lastGrant+'.json'
const observe=async fn=>{
  const provider=new HttpProvider('https://testnet.flop.network/')
  try{
    const api=await ApiPromise.create({provider,noInitWarn:true,throwOnConnect:true})
    return await fn(api,await snapshot(api),await rules())
  }finally{await provider.disconnect()}
}

async function report(api,s,f){
  const d=address?ledger():null
  const view={network:'testnet',height:s.height,feeMultiplier:units(s.mult),faucet:f}
  if(address)Object.assign(view,{balance:units(s.free),nonce:s.nonce,vouchersRaw:String(s.voucher),
    vouchersScaled:units(s.voucher),stopped:has('STOP'),locked:has('worker.lock')})
  if(d){
    Object.assign(view,{completedAttempts:d.history.length,settled:d.history.filter(a=>a.proof).length,
      refunded:d.history.filter(a=>a.refund).length,openFailed:d.history.filter(a=>a.failure).length,
      pendingSettlements:backlog(d).length,grants:d.grants.length,claimJournal:has(journal(d))})
    if(d.current){
      const a=d.current,q=(await api.at(s.hash)).query.computeChannel
      const raw=await q.channels(a.channelId)
      view.channel={stage:a.stage,state:raw.isSome?raw.unwrap().state.type:'unconfirmed'}
      if(raw.isSome){
        const c=await inspect(api,a,s.hash)
        const evidence=await Promise.all([q.disputes(a.channelId),q.settledTurnIndices(a.channelId),q.sessionEvidenceRegistrations(a.channelId)])
        Object.assign(view.channel,{deadline:c.end,expired:s.height>c.end,
          evidence:evidence.map(x=>!(x.isNone||x.isEmpty))})
      }
    }
  }
  print(view)
}
async function reconcile(api,d,s){
  const a=d.current
  if(!a.openTx){
    const {state,next}=await resolveOpening(api,d)
    if(next)save(audit(next))
    return state
  }
  const c=await inspect(api,a,s.hash)
  const fee=await verifyOpen(api,a,c)
  if(c.state==='Closed'){
    const p=await verifySettlement(api,a.channelId,a.from,s.height)
    if(p){
      need(s.free+fee<=BigInt(a.freeBefore)&&s.free+fee+BigInt(a.escrow)>=BigInt(a.freeBefore),'CHECK_DEBIT')
      save(bookSettlement(d,p,s))
      return 'SETTLED'
    }
  }
  return recover(api,d,()=>save(audit(d)),active,s.hash)
}
async function claim(api,d,s,j){
  if(!j||deferred(j))matchWallet(d,s)
  else need(j.before===d.expectedFree&&s.nonce===d.expectedNonce&&s.free>=BigInt(j.before)&&
    s.voucher===BigInt(d.expectedVoucher)&&!s.frozen&&!s.reserved,'CHECK_CLAIM_BASELINE')
  const anchor=backlog(d).find(a=>BigInt(a.proof.minerPaid)>=target)
  const p=await verifySettlement(api,anchor.channelId,anchor.from,s.height)
  need(p&&p.txHash===anchor.proof.txHash&&p.block===anchor.proof.block&&p.minerPaid===anchor.proof.minerPaid,'CHECK_CLAIM_PROOF')
  const r=await refill(api,p,d.lastGrant,active,d.expectedFree)
  if(r.status==='blocked')throw Error('CHECK_CLAIM')
  if(r.status!=='confirmed')return 'REFILL_PENDING'
  const after=await snapshot(api)
  if(after.height<r.block)return 'REFILL_PENDING'
  save(bookGrant(d,r,after))
  return 'REFILL_CONFIRMED'
}
async function runOrder(s,d,probe){
  const route=await connectRoute({block:s.height,hash:s.hash.toHex()})
  try{
    const current=await snapshot(route.api)
    if(!probe)matchWallet(d,current)
    return await order(route.api,current,d,probe)
  }finally{await route.provider.disconnect()}
}
async function step(api,s,f,until){
  need(active()&&f.matched,'CHECK_NETWORK_OR_STOP')
  const d=ledger()
  need(d&&until>=d.history.length+(d.current?1:0)&&until<=10*Math.min(3,1+Math.floor(d.history.length/10)),'CHECK_BATCH')
  const j=has(journal(d))?read(journal(d)):null
  need(!has('refill.lock')&&!(j&&!deferred(j)&&d.current),'CHECK_CLAIM_LOCK')
  const action=plan(d,f,j,until)
  if(action==='VERIFY')return reconcile(api,d,s)
  if(action==='CLAIM')return claim(api,d,s,j)
  matchWallet(d,s)
  if(action!=='OPEN')return action
  try{return await runOrder(s,d,false)}catch(e){
    // If submit was even possible, the durable intent owns the next cycle.
    if(ledger().current)return 'VERIFY'
    if(e.message?.startsWith('No verified Chat route'))return 'WAIT_MINER'
    if(e.cause?.message==='WAIT_FRESH_QUOTE'||e.message?.startsWith('no live signed offer matches'))return 'WAIT_FRESH_QUOTE'
    throw e
  }
}
async function loop(until){
  while(active()){
    let state
    try{
      state=await observe((api,s,f)=>step(api,s,f,until))
    }catch(e){
      if(/^WAIT_[A-Z_]+$/.test(e.message))state=e.message
      else if(e.message==='fetch failed'||e.name==='TimeoutError')state='WAIT_RPC'
      else{stop();throw e}
    }
    print({time:new Date().toISOString(),state})
    if(state==='DONE')return
    if(/^(CHECK_|MANUAL_|BLOCKED_)/.test(state)){stop();throw Error(state)}
    const wait=['SETTLED','REFILL_CONFIRMED','REFUND_CONFIRMED','OPEN_RECOVERED','VERIFY_SETTLEMENT'].includes(state)?5:
      state==='WAIT_FEES'?20:state==='WAIT_MINER_RATE_LIMIT'?120:60
    for(let i=0;i<wait&&active();i++)await delay(1000)
  }
}
async function main(args){
  const [cmd='status',flag,n]=args
  if(args.length===1){
    if(cmd==='--version')return console.log(metadata.version)
    if(cmd==='demo')return print(demo())
    if(cmd==='--help'||cmd==='-h')return console.log(`FLOP Testnet Agent v${metadata.version}
Usage: node src/cli.mjs [command]

  demo             Compare synthetic quotes offline
  status           Read finalized network status (default)
  market           Compare advertised escrow by model
  probe            Check offers and fees for FLOP_ADDRESS
  init             Create a local ledger for FLOP_ADDRESS
  live --until N   Sign on Testnet up to N cumulative attempts (1-30, batches of 10)
  stop             Write a persistent stop marker for FLOP_ADDRESS
  --version        Print the installed version

Only live can sign. Read SECURITY.md and docs/OPERATIONS.md first.`)
  }
  if(cmd==='live'){
    need(args.length===3&&flag==='--until'&&/^(?:[1-9]|[12][0-9]|30)$/.test(n),'USAGE_LIVE_UNTIL')
    return exclusive(()=>loop(Number(n)))
  }
  need(args.length<=1,'CHECK_ARGUMENTS')
  if(cmd==='status')return observe(report)
  if(cmd==='market')return observe(async(_,s)=>{
    const task=await marketTask(s.height,{open:0n})
    print({block:s.height,offers:task?.data.offers??[]})
  })
  await checkAddress()
  if(cmd==='stop'){stop();return print({state:'STOP_REQUESTED'})}
  if(cmd==='probe')return observe(async(_,s,f)=>{
    need(f.matched,'CHECK_RULES')
    print(await runOrder(s,initial(s),true))
  })
  if(cmd==='init')return exclusive(()=>observe(async(_,s,f)=>{
    need(f.matched&&!has('ledger.json')&&!has('ledger.tmp')&&s.free>0n,'CHECK_INITIAL_STATE')
    save(initial(s))
    print({state:'INITIALIZED',height:s.height})
  }))
  throw Error('CHECK_ARGUMENTS')
}
try{await main(process.argv.slice(2))}catch(e){
  const reason=e.message?.startsWith('No verified Chat route')?'NO_VERIFIED_MINER':
    /^[A-Z_]{3,64}$/.test(e.message)?e.message:e.code==='EEXIST'?'LOCK_EXISTS':'REVIEW_REQUIRED'
  console.error(reason)
  process.exitCode=1
}
