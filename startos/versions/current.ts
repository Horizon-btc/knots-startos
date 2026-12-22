import { FileHelper, IMPOSSIBLE, VersionInfo } from '@start9labs/start-sdk'
import { rm } from 'fs/promises'
import { bitcoinConfFile } from '../fileModels/bitcoin.conf'
import { rpcBindingBeforeRest } from './rpcBinding'

const bitcoinConfText = FileHelper.string(bitcoinConfFile.path)

export const current = VersionInfo.of({
  version: '#knots:29.5.1:5',
  releaseNotes: {
    en_US: `Now shows AssumeUTXO statistics during loading and ask for a datacarriersize value upon first install.`,
  },
  migrations: {
    up: async ({ effects }) => {},
    // Keep with the release that moves REST to `rpc-local` (see rpcBinding.ts).
    down: async ({ effects }) => {
      const conf = await bitcoinConfFile.read().once()
      await bitcoinConfText.update(effects, (text) =>
        text === null ? null : rpcBindingBeforeRest(text, !!conf?.prune),
      )
    },
    other: {
      // `#knotsrdts` (the "Bitcoin Knots plus BIP-110" build) is being
      // retired. Users on it can move here; preserve their RDTS acceptance
      // so the consensusrules critical-task gate doesn't re-fire. No
      // `down` — `#knotsrdts` is being de-listed, so the inverse path
      // can't be selected by a user.
      ['^#knotsrdts:29.3']: {
        up: async ({ effects }) => {},
      },
    },
  },
})
