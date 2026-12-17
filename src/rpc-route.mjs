import {spec} from './network-policy.mjs'
// Only public reads run during selection. A live session stays on a single
// provider. Never replay a call, subscription or transaction across providers.
import {ApiPromise,WsProvider} from '@polkadot/api'
import {genesis} from './status.mjs'
const endpoints=Object.freeze([
  'wss://testnet.flop.network/',
  'wss://flop-testnet-rpc.publicnode.com/'
])
const close=async w=>{try{await w.disconnect()}catch{}}
export function matchesChain(ref,zero,block,version,methods){
  return Number.isSafeInteger(ref.block)&&ref.block>0&&/^0x[a-f0-9]{64}$/.test(ref.hash)&&
    zero===genesis&&block===ref.hash&&version?.specVersion===spec&&
    Array.isArray(methods?.methods)&&methods.methods.includes('author_submitAndWatchExtrinsic')
}
async function openRoute(endpoint,ref){
  const ws=new WsProvider(endpoint,false,{},25000)
  let timer,connected,failed
  try{
    const ready=new Promise((resolve,reject)=>{
      connected=ws.on('connected',resolve)
      failed=ws.on('error',()=>reject(Error('WS_UNAVAILABLE')))
    })
    const test=async()=>{
      await Promise.all([ready,ws.connect()])
      const values=await Promise.all([
        ws.send('chain_getBlockHash',[0]),ws.send('chain_getBlockHash',[ref.block]),
        ws.send('state_getRuntimeVersion',[ref.hash]),ws.send('rpc_methods',[])
      ])
      if(!matchesChain(ref,...values))throw Error('WS_MISMATCH')
      return ws
    }
    return await Promise.race([test(),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('WS_TIMEOUT')),12000)
    })])
  }catch(e){await close(ws);throw e}
  finally{clearTimeout(timer);connected?.();failed?.()}
}
export async function checkRoutes(ref){
  return Object.fromEntries(await Promise.all(endpoints.map(async endpoint=>{
    const host=new URL(endpoint).hostname
    try{const ws=await openRoute(endpoint,ref);await close(ws);return [host,'MATCHED']}
    catch(e){return [host,e.message==='WS_MISMATCH'?'MISMATCH':'UNAVAILABLE']}
  })))
}
export async function connectRoute(ref){
  for(const endpoint of endpoints){
    let ws,timer
    try{
      ws=await openRoute(endpoint,ref)
      const api=await Promise.race([ApiPromise.create({provider:ws,noInitWarn:true,throwOnConnect:true}),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('WS_INIT')),30000)})])
      if(!ws.isConnected||api.genesisHash.toHex()!==genesis||api.runtimeVersion.specVersion.toNumber()!==spec)
        throw Error('WS_MISMATCH')
      const tip=await api.rpc.chain.getFinalizedHead(), at=await api.at(tip)
      const [header,time]=await Promise.all([api.rpc.chain.getHeader(tip),at.query.timestamp.now()])
      if(header.number.toNumber()<ref.block||Math.abs(Date.now()-time.toNumber())>90000)throw Error('WS_STALE')
      return {api,provider:ws,host:new URL(endpoint).hostname}
    }catch{if(ws)await close(ws)}
    finally{clearTimeout(timer)}
  }
  throw Error('WAIT_RPC')
}
