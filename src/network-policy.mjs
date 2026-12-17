// Pinned to the reviewed Testnet runtime. Unknown upgrades still fail closed.
export const spec=1014057
export const starter=5
export function validAgent(a){
  return a?.minimumRefillSpendFlop==='0.425'&&a.claimPath==='/v1/testnet/agent-claims'&&
    a.grantFlop===starter&&a.refillFlop===10&&a.refillSpendMultiplier===2&&a.rolling24HourCapFlop===100
}
export function availability(rules){
  return {faucet:rules.faucet?.status,accepting:rules.faucet?.agent?.queue?.accepting,
    ready:rules.claimService?.indexerReady===true&&rules.stale===false&&rules.signingHeld===false}
}
// A funded wallet can pay for one inference even when grants are unavailable.
// A pending claim is reconciled before the next purchase.
export function canBuy({faucet,accepting,ready}){
  return ready===true&&accepting===true&&(faucet==='open'||faucet==='low_balance')
}
