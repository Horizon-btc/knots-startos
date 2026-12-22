import { actions } from '../actions'
import { retireChainstateTaskOnPrune } from '../actions/reindexChainstate'
import { restoreInit } from '../backups'
import { dependencies } from '../dependencies'
import { versionGraph } from '../versions'
import { setInterfaces } from '../interfaces'
import { sdk } from '../sdk'
import { requestDataCarrierSize } from './requestDataCarrierSize'
import { seedFiles } from './seedFiles'
import { watchHosts } from './watchHosts'

export const init = sdk.setupInit(
  restoreInit,
  versionGraph,
  seedFiles,
  setInterfaces,
  dependencies,
  actions,
  retireChainstateTaskOnPrune,
  requestDataCarrierSize,
  watchHosts,
)

export const uninit = sdk.setupUninit(versionGraph)
