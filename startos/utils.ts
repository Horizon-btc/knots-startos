import { T } from '@start9labs/start-sdk'
import { storeJson } from './fileModels/store.json'
import { i18n } from './i18n'
import { sdk } from './sdk'

// Host ids (the `sdk.MultiHost.of` groups) — distinct from the interface ids
// exported on them. Used for `sdk.host.getOwn`/`get` lookups.
export const rpcHostId = 'rpc'
export const peerHostId = 'peer'
export const zmqHostId = 'zmq'

/**
 * The whitelisted p2p listener, for services on the LXC bridge. Bound without
 * an exported interface, so it is reachable only over the bridge — a dependent
 * resolves it with `sdk.host.getBridgeAddress({ hostId: peerLocalHostId,
 * internalPort: peerPortLocal })`.
 *
 * A dependent that fetches blocks over p2p (electrs, NBXplorer) must use this
 * host rather than `peerHostId`: the latter maps onto the plain `bind`, where
 * it lands with no permissions alongside public inbound peers.
 */
export const peerLocalHostId = 'peer-local'

/**
 * bitcoind's own RPC listener, REST included, for services on the LXC bridge.
 * Bound without an exported interface, so it is reachable only over the
 * bridge — a dependent resolves it with `sdk.host.getBridgeAddress({ hostId:
 * rpcLocalHostId, internalPort: rpcPortLocal })`.
 *
 * `rpcHostId` maps onto the proxy, which answers JSON-RPC only, so a dependent
 * that reads over REST (electrs) must use this host. It bypasses the proxy, so
 * a pruned node's missing blocks are not fetched here.
 */
export const rpcLocalHostId = 'rpc-local'

// Interface ids (the exported service interfaces on the hosts above).
export const rpcInterfaceId = 'rpc'
export const peerInterfaceId = 'peer'
export const zmqBlockInterfaceId = 'zmq-block'
export const zmqTxInterfaceId = 'zmq-tx'

export const zmqPortBlock = 28332
export const zmqPortTransaction = 28333

/** Host-side port the public `peer` binding prefers — the canonical p2p port. */
export const peerPortExternal = 8333
/** Container port bitcoind plain-binds (`bind`); the `peer` binding maps here. */
export const peerPortInternal = 58333
/** Container port bitcoind whitelists (`whitebind`); the `peer-local` binding maps here. */
export const peerPortLocal = 58334

/** Container port the proxy serves JSON-RPC on; the `rpc` binding maps here. */
export const rpcPort = 8332
/** Container port bitcoind binds (`rpcbind`); the `rpc-local` binding maps here. */
export const rpcPortLocal = 58332

export const rpcbind = `0.0.0.0:${rpcPortLocal}`
export const rpcallowip = '0.0.0.0/0'

export const rootDir = '/root/.bitcoin'
export const rpccookiefile = '.cookie'

/** The volume dependents mount read-only for RPC, holding copies bitcoind
 *  never touches. Mount the volume, never a file in it: each start replaces
 *  the files. Not backed up. */
export const rpcVolumeId = 'public'
export const rpcCookieName = '.cookie'
/** bitcoind's `prune` setting, `0` when unpruned. */
export const rpcPruneName = 'prune'

export const bitcoinMounts = sdk.Mounts.of().mountVolume({
  volume: sdk.volumes.main,
  subpath: null,
  mountpoint: rootDir,
  readonly: false,
})

export type GetNetworkInfo = {
  connections: number
  connections_in: number
  connections_out: number
}

export type GetChainstates = {
  headers: number
  chainstates: {
    blocks: number
    bestblockhash: string
    snapshot_blockhash?: string
    validated: boolean
  }[]
}

export type GetBlockchainInfo = {
  chain: string
  blocks: number
  headers: number
  bestblockhash: string
  difficulty: number
  mediantime: number
  verificationprogress: number
  initialblockdownload: boolean
  chainwork: string
  size_on_disk: number
  pruned: boolean
  pruneheight?: number
  automatic_pruning?: boolean
  prune_target_size?: number
  softforks: Record<
    string,
    {
      type: string
      bip9?: {
        status: string
        bit?: number
        start_time: number
        timeout: number
        since: number
        statistics?: {
          period: number
          threshold: number
          elapsed: number
          count: number
          possible: boolean
        }
      }
      height?: number
      active: boolean
    }
  >
  warnings: string
}

/** RPC connection args shared by bitcoin-cli and shell-script wrappers.
 *  Pass `wallet` to scope a wallet RPC to a specific wallet — required once
 *  more than one wallet is loaded, or bitcoind fails with error -19. */
export function rpcArgs(opts: { wallet?: string } = {}): string[] {
  return [
    `-conf=${rootDir}/bitcoin.conf`,
    `-rpccookiefile=${rootDir}/.cookie`,
    `-rpcport=${rpcPortLocal}`,
    ...(opts.wallet !== undefined ? [`-rpcwallet=${opts.wallet}`] : []),
  ]
}

/** Full bitcoin-cli command prefix for actions running in temp subcontainers. */
export function bitcoinCliArgs(opts: { wallet?: string } = {}): string[] {
  return ['bitcoin-cli', ...rpcArgs(opts)]
}

/** Historical hardcoded wallet name used by the Wallet-group Actions. */
export const defaultWalletName = 'coin'

/** The fee-rate field Send Coins and Send All Coins share. A text pattern,
 *  which the SDK checks on every path (form, start-cli, direct RPC). */
export const walletSendFee = sdk.Value.dynamicText(async () => ({
  name: i18n('Fee'),
  description: i18n(
    'Fee rate in sat/vB: greater than 0 and at most 1000, with up to 3 decimal places.',
  ),
  required: true,
  default: null,
  patterns: [
    {
      regex: '^(?=.*[1-9])([0-9]{1,3}(\\.[0-9]{1,3})?|1000(\\.0{1,3})?)$',
      description: i18n(
        'Must be greater than 0 and at most 1000 sat/vB, with up to 3 decimal places.',
      ),
    },
  ],
}))

/** Display label for a wallet name — bitcoind's default wallet is '' (empty). */
export function walletLabel(name: string): string {
  return name === '' ? i18n('(default wallet)') : name
}

/** The wallet the Wallet-group Actions are currently pointed at
 *  (set via the Select Wallet action, defaults to `coin`).
 *  Pass `effects` to subscribe reactively (metadata builders); omit it for a
 *  one-shot read (execution functions). */
export async function getSelectedWallet(effects?: T.Effects): Promise<string> {
  const store = effects
    ? await storeJson.read().const(effects)
    : await storeJson.read().once()
  return store?.selectedWallet ?? defaultWalletName
}

/** True if `name` is safe to embed in a filesystem path under the datadir.
 *  Notably rejects the default wallet '' (its wallet dir IS the datadir root)
 *  and anything containing path separators. */
export function isPathSafeWalletName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\')
  )
}

/** Make sure the selected wallet is loaded before issuing wallet RPCs.
 *  For the historical default wallet `coin` this preserves the old behavior
 *  of creating it if it doesn't exist yet. For any other wallet we only
 *  attempt a load — "already loaded" errors are ignored via non-failing exec. */
export async function ensureWalletLoaded(
  subc: { exec: (cmd: string[]) => Promise<unknown> },
  opts: { wallet: string },
): Promise<void> {
  if (opts.wallet === defaultWalletName) {
    await subc.exec([
      'bitcoin-cli',
      ...rpcArgs(),
      'createwallet',
      defaultWalletName,
    ])
  }
  await subc.exec(['bitcoin-cli', ...rpcArgs(), 'loadwallet', opts.wallet])
}

/** Absolute on-disk path of a wallet's directory. Mirrors bitcoind's
 *  GetWalletDir(): wallets live under `<datadir>/wallets/` when that directory
 *  exists, otherwise directly in the datadir. Callers must pre-validate `wallet`
 *  with isPathSafeWalletName before deleting the returned path. */
export async function resolveWalletDir(
  subc: { exec: (cmd: string[]) => Promise<{ exitCode: number | null }> },
  wallet: string,
): Promise<string> {
  const walletsRoot = `${rootDir}/wallets`
  const hasWalletsRoot =
    (await subc.exec(['test', '-d', walletsRoot])).exitCode === 0
  return `${hasWalletsRoot ? walletsRoot : rootDir}/${wallet}`
}

export const zmqBundle = {
  zmqpubrawblock: `tcp://[::]:${zmqPortBlock}`,
  zmqpubhashblock: `tcp://[::]:${zmqPortBlock}`,
  zmqpubrawtx: `tcp://[::]:${zmqPortTransaction}`,
  zmqpubhashtx: `tcp://[::]:${zmqPortTransaction}`,
  zmqpubsequence: `tcp://[::]:${zmqPortTransaction}`,
}
