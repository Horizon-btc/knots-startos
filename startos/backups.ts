import { sdk } from './sdk'
import { assertWalletsOutside } from './walletLayout'

const excludedDataDirs = [
  'blocks',
  'chainstate',
  'chainstate_snapshot',
  'indexes',
  'tmp/snap',
]

export const { createBackup, restoreInit } = sdk.setupBackups(async () =>
  sdk.Backups.ofVolumes('main')
    .setOptions({
      exclude: [...excludedDataDirs.map((dir) => `/${dir}/`), '/.cookie'],
    })
    .setPreBackup(() =>
      assertWalletsOutside(sdk.volumes.main.path, excludedDataDirs),
    ),
)
