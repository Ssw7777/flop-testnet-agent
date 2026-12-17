import {mkdirSync,existsSync,readFileSync,writeFileSync,renameSync,unlinkSync,realpathSync,statSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join,isAbsolute,relative,sep} from 'node:path'
import {homedir} from 'node:os'
import {createHash} from 'node:crypto'
import {address,genesis,checkAddress} from './status.mjs'
const root=realpathSync(fileURLToPath(new URL('../',import.meta.url)))
const base=join(homedir(),'.flop-testnet-agent',createHash('sha256').update(address).digest('hex'))
export function local(name){
  if(!address||!/^[\w.-]+$/.test(name)||name.startsWith('.'))throw Error('INVALID_STATE_PATH')
  return join(base,name)
}
export const has=name=>existsSync(local(name))
export const read=name=>JSON.parse(readFileSync(local(name),'utf8'))
export const json=value=>JSON.stringify(value,(_,x)=>typeof x==='bigint'?String(x):x)
let locked=false,interrupt=false
export const active=()=>locked&&!interrupt&&!has('STOP')&&readFileSync(local('worker.lock'),'utf8')===String(process.pid)
export function stop(){
  mkdirSync(base,{recursive:true,mode:0o700})
  if(!has('STOP'))writeFileSync(local('STOP'),'STOP',{flag:'wx',flush:true,mode:0o600})
}
export async function exclusive(fn){
  await checkAddress()
  mkdirSync(base,{recursive:true,mode:0o700})
  if(has('STOP')||has('refill.lock'))throw Error('CHECK_STOP_OR_LOCK')
  writeFileSync(local('worker.lock'),String(process.pid),{flag:'wx',flush:true,mode:0o600})
  locked=true
  const quit=()=>{interrupt=true}
  process.on('SIGINT',quit)
  process.on('SIGTERM',quit)
  try{return await fn()}finally{
    process.off('SIGINT',quit)
    process.off('SIGTERM',quit)
    locked=false
    if(readFileSync(local('worker.lock'),'utf8')===String(process.pid))unlinkSync(local('worker.lock'))
  }
}
export function save(d){
  if(!locked||d.address!==address||d.genesis!==genesis||readFileSync(local('worker.lock'),'utf8')!==String(process.pid))throw Error('CHECK_LOCK')
  writeFileSync(local('ledger.tmp'),json(d),{mode:0o600,flush:true})
  renameSync(local('ledger.tmp'),local('ledger.json'))
}
function outside(path){
  if(!path||!isAbsolute(path))throw Error('CHECK_KEY_PATH')
  const name=realpathSync(path),rel=relative(root,name)
  if(!(rel.startsWith('..'+sep)||isAbsolute(rel))||!statSync(name).isFile())throw Error('CHECK_KEY_PATH')
  return name
}
export async function withKey(fn){
  if(!active())throw Error('CHECK_LOCK')
  const {Keyring}=await import('@polkadot/keyring')
  await checkAddress()
  const data=JSON.parse(readFileSync(outside(process.env.FLOP_KEYSTORE),'utf8'))
  if(data.address!==address||!data.encoding?.type?.includes('xsalsa20-poly1305'))throw Error('CHECK_KEYSTORE')
  const key=new Keyring({type:'sr25519',ss58Format:42}).addFromJson(data)
  try{
    key.decodePkcs8(readFileSync(outside(process.env.FLOP_PASSWORD_FILE),'utf8').replace(/\r?\n$/,''))
    if(!active()||key.isLocked||key.type!=='sr25519'||key.address!==address)throw Error('CHECK_SIGNER')
    return await fn(key)
  }finally{key.lock()}
}
