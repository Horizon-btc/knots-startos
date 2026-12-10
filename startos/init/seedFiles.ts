import { mkdir } from 'fs/promises'
import {
  archivalMin,
  bitcoinConfFile,
  defaultDatacarriercost,
  defaultDbbatchsize,
  defaultDbcache,
  diskUsage,
  minPrune,
} from '../fileModels/bitcoin.conf'
import { storeJson } from '../fileModels/store.json'
import { sdk } from '../sdk'
import { walletDir } from '../walletLayout'

export const seedFiles = sdk.setupOnInit(async (effects, kind) => {
  if (!kind) return

  // install, update, restore
  // A restore brings back no chainstate.
  await storeJson.merge(
    effects,
    kind === 'restore' ? { fullySynced: false, snapshotInUse: false } : {},
  )

  if (kind === 'install') {
    await mkdir(sdk.volumes.main.subpath(walletDir), { recursive: true })
    await bitcoinConfFile.merge(effects, {
      zmqEnabled: true,
      blockfilters: { blockfilterindex: true },
      dbcache: defaultDbcache(),
      dbbatchsize: defaultDbbatchsize(),
      natpmp: false,
      datacarriercost: defaultDatacarriercost,
      prune: (await diskUsage()).total < archivalMin ? minPrune : 0,
    })
  } else {
    // Remove the SAM settings that made bitcoind generate its own address.
    await bitcoinConfFile.merge(effects, {
      raw: { i2psam: undefined, i2pacceptincoming: undefined },
    })
  }
})
