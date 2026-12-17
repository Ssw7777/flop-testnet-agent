import {decodeAddress,encodeAddress,cryptoWaitReady} from '@polkadot/util-crypto'
import {spec,validAgent,availability} from './network-policy.mjs'
export const address=process.env.FLOP_ADDRESS?.trim()||''
export async function checkAddress(){
  await cryptoWaitReady()
  if(!address||encodeAddress(decodeAddress(address),42)!==address)throw Error('INVALID_FLOP_ADDRESS')
}
export const genesis='0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800'
export const faucet='https://faucet.flop.network'
export async function get(url,opts={}){
  const res=await fetch(url,{...opts,redirect:'error',signal:AbortSignal.timeout(25000)})
  if(!res.ok) throw Error('HTTP '+res.status+' '+url)
  return res.json()
}
export async function rpc(method,params=[]){
  const r=await get('https://testnet.flop.network/',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})
  if(r.error||r.result===undefined) throw Error(method+': '+JSON.stringify(r.error))
  return r.result
}
export function units(n){return (n/10n**18n)+'.'+String(n%10n**18n).padStart(18,'0').replace(/0+$/,'').padEnd(1,'0')}

export async function rules(){
  const [chain,r]=await Promise.all([get(faucet+'/chain'),get(faucet+'/limits')])
  if(chain.network!=='testnet'||chain.genesisHash!==genesis||chain.decimals!==18||!chain.asyncClaims||
    r.network!=='testnet'||r.claimService?.genesisHash!==genesis||r.stale!==false)throw Error('CHECK_FAUCET_IDENTITY')
  const a=r.faucet.agent
  return {...availability(r),funded:r.faucet.funded===true,matched:validAgent(a),cap:a.rolling24HourCapFlop,
    waiting:a.queue?.waiting,threshold:a.minimumRefillSpendFlop}
}
export const asset='0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee'
export async function snapshot(api){
  const hash=await api.rpc.chain.getFinalizedHead(),at=await api.at(hash)
  const v=at.runtimeVersion
  if(api.genesisHash.toHex()!==genesis||v.specVersion.toNumber()!==spec||api.runtimeVersion.specVersion.toNumber()!==spec||
    v.transactionVersion.toNumber()!==2||at.consts.computeChannel.inferenceFeeMinerSharePpt.toString()!=='850')throw Error('CHECK_RUNTIME')
  const [head,time,mult]=await Promise.all([api.rpc.chain.getHeader(hash),at.query.timestamp.now(),at.query.transactionPayment.nextFeeMultiplier()])
  if(!head.hash.eq(hash)||Math.abs(Date.now()-time.toNumber())>90000)throw Error('STALE_HEAD')
  const base={hash,height:head.number.toNumber(),mult:mult.toBigInt(),ed:at.consts.balances.existentialDeposit.toBigInt()}
  if(!address)return base
  await checkAddress()
  const [acc,credit]=await Promise.all([at.query.system.account(address),at.query.assets.account(asset,address)])
  return {...base,nonce:acc.nonce.toNumber(),free:acc.data.free.toBigInt(),frozen:acc.data.frozen.toBigInt(),
    reserved:acc.data.reserved.toBigInt(),voucher:credit.isSome?credit.unwrap().balance.toBigInt():0n}
}
