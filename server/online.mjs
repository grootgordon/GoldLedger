import {createOnlineRoutes} from './http/online.mts'
import {execute} from './ledger.mjs'

// Compatibility for direct in-process callers and prior database adapters.
export function onlineRoutes(db,adminKey){
  return createOnlineRoutes(db,adminKey,execute)
}
