import { FileHelper, z } from '@start9labs/start-sdk'
import { sdk } from '../sdk'

export const shape = z
  .object({
    reindexBlockchain: z.boolean().catch(false),
    reindexChainstate: z.boolean().catch(false),
    fullySynced: z.boolean().catch(false),
    snapshotInUse: z.boolean().catch(false),
    /** Wallet that the Wallet-group Actions operate on. Defaults to the
     *  historical hardcoded wallet name so existing installs are unchanged. */
    selectedWallet: z.string().catch('coin'),
    /** The last assumeutxo form input, so a retry after a failed or cut
     *  download opens with the same source and resumes it. */
    lastSnapshotInput: z
      .object({
        source: z.string(),
        url: z.string().nullable(),
      })
      .nullable()
      .catch(null),
  })
  .strip()

export const storeJson = FileHelper.json(
  {
    base: sdk.volumes.main,
    subpath: '/store.json',
  },
  shape,
)
