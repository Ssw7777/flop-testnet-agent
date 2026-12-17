// No wallet loading, signing, or channel opening. Only use the Testnet Chat relay.
import {computeChannel as cc,listDirectSessionOffers} from '@flop-labs/sdk'
import {decodeAddress,encodeAddress} from '@polkadot/util-crypto'
import {local} from './store.mjs'
import {existsSync,readFileSync,writeFileSync,renameSync} from 'node:fs'
import {address,genesis,get} from './status.mjs'
const origin='https://chat.flop.network'
const indexerUrl='https://mailbox.testnet.flop.network'
const MAX_TRY=5,MINER_RETRY_S=1800
const coolFile=local('miners.json'),temp=local('miners.tmp')
export function coolMiner(miner){
  if(!/^5[1-9A-HJ-NP-Za-km-z]{47}$/.test(miner))return
  const data=existsSync(coolFile)?JSON.parse(readFileSync(coolFile,'utf8')):{}
  for(const [key,t] of Object.entries(data))if(t<=Date.now())delete data[key]
  data[miner]=Date.now()+MINER_RETRY_S*1000
  writeFileSync(temp,JSON.stringify(data));renameSync(temp,coolFile)
}
const hex=x=>'0x'+Buffer.from(x).toString('hex')
const bytes=x=>{if(!/^0x[a-f0-9]{64}$/.test(x))throw Error('hash');return Buffer.from(x.slice(2),'hex')}
const str=x=>new TextDecoder('utf-8',{fatal:true}).decode(x.toU8a(true))
const eq=(a,b)=>Buffer.from(a).equals(Buffer.from(b))
const valid=(test,reason)=>{if(!test)throw Error(reason)}
export async function candidate(api,cap=500000000000000000n,remember=false,skip=new Set()){
 valid(api.genesisHash.toHex()===genesis,'wrong chain')
 await cc.ready()
 const [directory,catalog,head]=await Promise.all([get(origin+'/api/miner-relay'),get('https://gateway.testnet.flop.network/v1/models'),api.rpc.chain.getFinalizedHead()])
 const at=await api.at(head), registry=at.query.modelRegistry
 const rows=directory.data.filter(r=>/^5[1-9A-HJ-NP-Za-km-z]{47}$/.test(r.miner)&&r.miner!==address&&/^qwen\/[a-z0-9.-]+$/.test(r.model)&&r.expiresAt>Date.now()+8000&&/^\d{1,39}$/.test(r.minEscrowRaw)&&BigInt(r.minEscrowRaw)<=cap)
 const cold=existsSync(coolFile)?JSON.parse(readFileSync(coolFile,'utf8')):{}
 const failures=[]
 rows.sort((a,b)=>BigInt(a.minEscrowRaw)<BigInt(b.minEscrowRaw)?-1:BigInt(a.minEscrowRaw)>BigInt(b.minEscrowRaw)?1:0)
 const candidates=rows.filter((r,i)=>!skip.has(r.miner)&&!(cold[r.miner]>Date.now())&&rows.findIndex(x=>x.miner===r.miner)===i)
 for(const route of candidates.slice(0,MAX_TRY)){
  const {model,miner}=route
  try{
   const account=decodeAddress(miner)
   valid(encodeAddress(account,42)===miner,'bad miner')
   const endpoint=origin+'/api/miner-session/'+miner
   const x=catalog.data.find(v=>v.id===model)?.['x-flop']
   valid(x,'no matching model')
   const prices=x.price_sources.filter(p=>eq(decodeAddress(p.miner_address),account)&&Date.parse(p.effective_at)<=Date.now()&&Date.parse(p.expires_at)>Date.now())
   valid(prices.length===1,'no current price')
   const expiresAt=Math.min(route.expiresAt,Date.parse(prices[0].expires_at))
   const modelHash=bytes(x.model_hash),precision=x.precision,enclaveKey=bytes(route.enclaveKey)
   const [state,modelRecord,policies,root]=await Promise.all([cc.readMinerCapacity(api,miner,head),registry.models(modelHash),registry.allowedDecodePolicies(modelHash),registry.measuredRoots(modelHash,['FP32','FP16','BF16','INT8','INT4','Mixed'][precision])])
   valid(state?.fits,'capacity')
   const entry=modelRecord.unwrap()
   valid(entry.status.toString()==='Verified'&&str(entry.modelName)===x.registry_model&&str(entry.version)===x.registry_version,'unverified registry model')
   valid(Array.from(entry.supportedPrecisions).some(v=>cc.modelPrecisionCode(v.toString())===precision),'precision')
   valid(policies.isSome&&policies.unwrap().length===1&&policies.unwrap()[0].toHex()===x.decode_policy_hash&&root.isSome,'policy or root')
   const identity={requestedSlug:model,registryModel:x.registry_model,registryVersion:x.registry_version,precision,modelHash,backendModelName:x.backend_model_name,measuredRoot:root.unwrap().toU8a(true),decodePolicyHash:bytes(x.decode_policy_hash)}
   const {offers,finalizedBlock}=await listDirectSessionOffers({api,indexerUrl,miner,modelHash,precision,maxFlop:cap})
   const signed=offers[0]
   valid(signed&&eq(signed.offer.enclaveKey,enclaveKey)&&signed.offer.capacityHint>0&&signed.offer.expiry>finalizedBlock+6n,'no signed spot terms')
   const evidence=await cc.fetchSessionInfoEvidence(endpoint,{genesisHash:api.genesisHash.toU8a(),account,enclaveKey,modelIdentity:identity},fetch,AbortSignal.timeout(12000))
   const probe=await fetch(endpoint+'/session/info',{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(9000)})
   await probe.body?.cancel()
   valid(probe.status===401&&/^[0-9a-f]{64}$/.test(probe.headers.get('x-flop-session-challenge')||''),'no session challenge '+probe.status)
   valid(expiresAt>Date.now()+3000,'expired')
   return {miner,model,endpoint,offer:signed.offer,identity,signed,evidence,expiresAt,price:prices[0],indexerUrl}
  }catch(e){failures.push(e.message.slice(0,110)); if(/429/.test(e.message))throw Error('WAIT_MINER_RATE_LIMIT');if(remember)coolMiner(miner)}
 }
 throw Error('No verified Chat route: '+rows.length+' eligible. '+failures.join(' | '))
}
