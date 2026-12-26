import {registerPlugin} from '@capacitor/core'
import {desktop,browser} from './platform.mjs'
import {serviceOrigin,remoteService} from './remote.mjs'
export {browser,desktop,android,pickDate,choose,makeReport,saveReport,supplierKeys} from './platform.mjs'
export {commandFor} from './remote.mjs'
export const serverOnly=true
export const configurable=desktop||!browser
export const endpoint=configurable?__SERVICE__||'':location.origin
export function serviceAt(value){
  if(!configurable&&/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(endpoint))return remoteService(endpoint)
  return remoteService(serviceOrigin(configurable?value:endpoint,desktop))
}
const vault=registerPlugin('GoldSession')
export async function recall(){
  if(!configurable)return null
  const raw=desktop?await window.go.main.Files.Recall():(await vault.read()).value
  if(!raw)return null
  const {origin,token}=JSON.parse(raw)
  return serviceAt(origin).session(token)
}
export async function remember(client){
  if(!configurable)return
  const value=client?JSON.stringify({origin:client.origin,token:client.token}):''
  if(desktop)await window.go.main.Files.Remember(value)
  else await vault.write({value})
}
