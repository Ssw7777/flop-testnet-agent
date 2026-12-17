import {get,units} from './status.mjs'
import {floor,ceiling} from './limits.mjs'
import {createHash} from 'node:crypto'
export async function marketTask(block,fees,previous){
  const [models,feed]=await Promise.all([get('https://gateway.testnet.flop.network/v1/models'),get('https://mailbox.testnet.flop.network/api/session-offers?limit=100')])
  return buildMarketTask(models,feed,block,fees,previous)
}

// Keep data acquisition separate so the offline demo uses the same filters as market.
export function buildMarketTask(models,feed,block,fees,previous){
  const catalog=new Map(models.data.filter(m=>/^[a-z0-9._/-]{1,100}$/i.test(m.id)).map(m=>[m['x-flop'].model_hash,m.id]))
  const byModel=new Map()
  for(const {offer:o,onChainFacts:f} of feed.data){
    const name=catalog.get(o.modelHash)
    if(!name||!f?.active||f.blacklisted||o.forward||!(+o.capacityHint>0)||+o.expiry<=block||!/^\d{1,34}$/.test(o.minEscrow))continue
    const bucket=byModel.get(name)??new Map()
    const val=BigInt(o.minEscrow)
    if(!bucket.has(o.miner)||val<bucket.get(o.miner))bucket.set(o.miner,val)
    byModel.set(name,bucket)
  }
  const sample=[...byModel].map(([model,prices])=>{
    const p=[...prices.values()].sort((a,b)=>a<b?-1:a>b?1:0)
    return {model,miners:p.length,base:p.filter(x=>x<=floor).length,max:p.filter(x=>x<=ceiling).length,median:Number(units((p[Math.floor(p.length/2)]+p[Math.floor((p.length-1)/2)])/2n)).toFixed(3)}
  }).sort((a,b)=>b.miners-a.miners||a.model.localeCompare(b.model)).slice(0,6)
  if(sample.length<2)return null
  const key=createHash('sha256').update(JSON.stringify(sample)).digest('hex')
  if(previous?.key===key)return null
  const data={offers:sample,openingFee:Number(units(fees.open)).toFixed(4)}
  const prompt='请用中文解读 FLOP 测试网报价。每个模型按矿工去重，miners 为样本矿工数，base、max 分别是最低托管不超过 0.65 和 0.80 的矿工数，median 是最低托管中位数。对比两个预算的可选范围、开通费，说明增加托管能选到哪些额外模型或矿工。若有上期数据，指出最值得注意的变化。数字只用所给样本，不能把报价当作成交或推断收益。限 150 字。当前 '+JSON.stringify(data)+(previous?.data?' 上次 '+JSON.stringify(previous.data):'')
  return {key,data,prompt,block}
}
