import { TOML } from '@start9labs/start-sdk'
import { access, readFile, rename, rm, writeFile } from 'fs/promises'
import {
  samHostId,
  samPort,
  socksHostId as i2pSocksHostId,
  socksPort as i2pSocksPort,
} from 'i2pd-startos/startos/utils'
import { socksHostId, socksPort } from 'tor-startos/startos/utils'
import { bytesOnDisk, snapshotDownload } from './actions/assumeutxo'
import { reindexBlockchain as reindexBlockchainAction } from './actions/reindexBlockchain'
import {
  prunedChainstateReason,
  reindexChainstate as reindexChainstateAction,
  reindexChainstateTaskId,
} from './actions/reindexChainstate'
import { type FatalErrorKind, watchFatalErrors } from './fatalErrors'
import { bitcoinConfFile } from './fileModels/bitcoin.conf'
import { storeJson } from './fileModels/store.json'
import { i18n } from './i18n'
import { sdk } from './sdk'
import {
  bitcoinCliArgs,
  bitcoinMounts,
  GetBlockchainInfo,
  GetChainstates,
  peerPortInternal,
  rootDir,
  rpccookiefile,
  rpcCookieName,
  rpcPort,
  rpcPortPruned,
  rpcPruneName,
  rpcVolumeId,
} from './utils'

const reindexReasons = {
  'corrupt-block':
    'Bitcoin found a corrupt block on disk. This may indicate failing hardware such as memory.',
  'block-database': 'Bitcoin found unreadable or corrupt block data.',
  chainstate: 'Bitcoin could not load its chainstate database.',
  'pruned-chainstate': prunedChainstateReason,
} as const satisfies Record<FatalErrorKind, string>

export const main = sdk.setupMain(async ({ effects }) => {
  /**
   * ======================== Setup ========================
   */
  console.log('Starting Bitcoin!')

  // get store.json but don't watch for changes
  const store = await storeJson.read().once()
  if (!store) {
    throw new Error('No store')
  }
  // get bitcoin.conf and watch for changes
  const bitcoinConf = await bitcoinConfFile.read().const(effects)
  if (!bitcoinConf) {
    throw new Error('No bitcoin.conf')
  }

  const { reindexBlockchain, reindexChainstate } = store

  // Tor SOCKS over the bridge. The bridge address only changes when tor's
  // binding does — with the 9050 fallback it stays constant across tor
  // install/update/uninstall, so this .const() never restarts Bitcoin unless
  // tor lands on a different port (then one healing restart). A dead bridge
  // address is just connection-refused, so -onion is always safe to pass.
  const torSocks = await sdk.host
    .getBridgeAddress(effects, {
      packageId: 'tor',
      hostId: socksHostId,
      internalPort: socksPort,
      fallbackPort: socksPort,
    })
    .const()

  // I2Pd SAM and SOCKS, same contract as Tor. The port fallback keeps the
  // address stable across i2pd install and removal. -i2pacceptincoming=0
  // below uses a transient SAM session for outbound only: a persistent
  // session would write i2p_private_key and advertise that address. Inbound
  // is solely the .b32.i2p address I2Pd exports onto the peer interface.
  const i2pSam = await sdk.host
    .getBridgeAddress(effects, {
      packageId: 'i2pd',
      hostId: samHostId,
      internalPort: samPort,
      fallbackPort: samPort,
    })
    .const()
  const i2pSocks = await sdk.host
    .getBridgeAddress(effects, {
      packageId: 'i2pd',
      hostId: i2pSocksHostId,
      internalPort: i2pSocksPort,
      fallbackPort: i2pSocksPort,
    })
    .const()

  // track Tor install/run state dynamically for the health check (no restart)
  let torInstalled = false
  let torRunning = false
  sdk.getStatus(effects, { packageId: 'tor' }).onChange((status) => {
    torInstalled = status !== null
    torRunning = status?.desired.main === 'running'
    return { cancel: false }
  })

  let i2pInstalled = false
  let i2pRunning = false
  sdk.getStatus(effects, { packageId: 'i2pd' }).onChange((status) => {
    i2pInstalled = status !== null
    i2pRunning = status?.desired.main === 'running'
    return { cancel: false }
  })

  const externalip = bitcoinConf.raw?.externalip
  const onlynetList = [bitcoinConf.onlynet ?? []].flat()
  const onlynetActive = onlynetList.length > 0
  const i2pExcluded = onlynetActive && !onlynetList.includes('i2p')

  // bitcoind sets IPV6_V6ONLY on an IPv6 bind, so the config file's IPv4 bind
  // stays; this one goes on the command line because the ini writer quotes a
  // value starting with `[`, which bitcoind does not unquote.
  const bitcoinArgs: string[] = [
    `-onion=${torSocks}`,
    `-bind=[::]:${peerPortInternal}`,
  ]
  if (!i2pExcluded) {
    bitcoinArgs.push(`-i2psam=${i2pSam}`, '-i2pacceptincoming=0')
  }

  // A chainstate-only rebuild queued before pruning was enabled is dropped.
  const rebuildingChainstate =
    !reindexBlockchain && reindexChainstate && !bitcoinConf.prune
  if (reindexBlockchain || rebuildingChainstate) {
    bitcoinArgs.push(reindexBlockchain ? '-reindex' : '-reindex-chainstate')
    // A sync completing after the request was queued can have set this again.
    store.fullySynced = false
  }
  if (reindexBlockchain || reindexChainstate) {
    await storeJson.merge(effects, {
      reindexBlockchain: false,
      reindexChainstate: false,
      fullySynced: store.fullySynced,
    })
  }

  // A critical task blocks startup until the user runs the reindex.
  const raiseReindexTask = (kind: FatalErrorKind) => {
    // Only a chainstate rebuild this service requested gets a task.
    if (kind === 'pruned-chainstate' && !rebuildingChainstate) return
    const reason = i18n(reindexReasons[kind])
    const task =
      kind === 'chainstate' && !bitcoinConf.prune
        ? sdk.action.createOwnTask(
            effects,
            reindexChainstateAction,
            'critical',
            {
              reason,
              replayId: reindexChainstateTaskId,
            },
          )
        : sdk.action.createOwnTask(
            effects,
            reindexBlockchainAction,
            'critical',
            {
              reason,
            },
          )
    task.catch((e) => console.error('Could not create the reindex task:', e))
  }

  const bitcoindSub = await sdk.SubContainer.eager(
    effects,
    { imageId: 'bitcoind' },
    bitcoinMounts,
    'bitcoind-sub',
  )

  const rpcCookiePath = `${rootDir}/${rpccookiefile}`
  const publish = async (name: string, data: string, mode?: number) => {
    const path = sdk.volumes[rpcVolumeId].subpath(name)
    await writeFile(`${path}.tmp`, data, { mode })
    await rename(`${path}.tmp`, path)
  }

  // Remove the cookie and its published copy, so a missing copy means
  // Bitcoin is down.
  for (const path of [
    `${bitcoindSub.rootfs}${rpcCookiePath}`,
    sdk.volumes[rpcVolumeId].subpath(rpcCookieName),
  ]) {
    await rm(path, { force: true, recursive: true })
  }
  // Drop a destination minted by an older package. Inbound is the address
  // I2Pd publishes, and -i2pacceptincoming=0 will not recreate this file.
  await rm(`${bitcoindSub.rootfs}${rootDir}/i2p_private_key`, { force: true })

  /**
   * ======================== Daemons ========================
   *
   * Unconditional daemons are chained synchronously on baseDaemons.
   * The proxy daemon uses an async factory that returns null to skip or
   * params to include. Type assertions (as [...]) are needed because async
   * factories weaken TypeScript's contextual typing.
   */

  const excludedByOnlynetResult = () => ({
    result: 'disabled' as const,
    message: i18n('Excluded by onlynet'),
  })

  // ---- Build daemon chain step by step ----

  const base = sdk.Daemons.of(effects).addOneshot('nocow', {
    subcontainer: bitcoindSub,
    exec: {
      command: ['chattr', '-R', '+C', rootDir],
    },
    requires: [],
  })

  const withBitcoind = await base
    .addDaemon('bitcoind', {
      subcontainer: bitcoindSub,
      exec: {
        command: ['bitcoind', ...bitcoinArgs],
        // One arena slows block validation, so a sync or reindex runs without it.
        env: store.fullySynced ? { MALLOC_ARENA_MAX: '1' } : undefined,
        sigtermTimeout: 300_000,
        onStderr: watchFatalErrors(process.stderr, raiseReindexTask),
      },
      ready: {
        display: 'RPC',
        fn: async () => {
          try {
            await access(`${bitcoindSub.rootfs}${rpcCookiePath}`)
          } catch {
            console.log('Waiting for cookie to be created')
            return {
              message: i18n('The Bitcoin RPC Interface is not ready'),
              result: 'starting',
            }
          }

          return sdk.healthCheck.checkPortListening(
            effects,
            bitcoinConf.prune ? rpcPortPruned : rpcPort,
            {
              successMessage: i18n('The Bitcoin RPC Interface is ready'),
              errorMessage: i18n('The Bitcoin RPC Interface is not ready'),
            },
          )
        },
      },
      requires: ['nocow'],
    })
    // Copies of the cookie and the prune setting for dependents, which mount
    // the `public` volume read-only instead of bitcoind's datadir.
    .addOneshot('publish-rpc', {
      subcontainer: null,
      exec: {
        fn: async () => {
          await publish(
            rpcCookieName,
            await readFile(`${bitcoindSub.rootfs}${rpcCookiePath}`, 'utf8'),
            0o600,
          )
          await publish(rpcPruneName, String(bitcoinConf.prune ?? 0))
          return null
        },
      },
      requires: ['bitcoind'],
    })
    .addHealthCheck('sync-progress', {
      ready: {
        display: i18n('Blockchain Sync'),
        trigger: sdk.trigger.statusTrigger(30_000, {
          starting: 5_000,
          failure: 5_000,
        }),
        fn: async () => {
          const res = await bitcoindSub.exec([
            ...bitcoinCliArgs({ prune: !!bitcoinConf.prune }),
            '-rpcconnect=127.0.0.1',
            'getblockchaininfo',
          ])

          if (
            res.exitCode === 0 &&
            res.stdout !== '' &&
            typeof res.stdout === 'string'
          ) {
            const info: GetBlockchainInfo = JSON.parse(res.stdout)

            if (info.initialblockdownload) {
              const percentage = (info.verificationprogress * 100).toFixed(2)
              return {
                message: i18n('Syncing blocks...${percentage}%', {
                  percentage,
                }),
                result: 'loading',
              }
            }

            return {
              message: i18n('Bitcoin is fully synced'),
              result: 'success',
            }
          }

          return {
            message: i18n('Bitcoin is starting…'),
            result: 'starting',
          }
        },
      },
      requires: ['bitcoind'],
    })
    // A loaded UTXO snapshot clears initialblockdownload at the tip while the
    // blocks beneath its base are still being downloaded and validated.
    .addHealthCheck('background-validation', {
      ready: {
        display: i18n('Background Validation'),
        trigger: sdk.trigger.statusTrigger(30_000, {
          starting: 5_000,
          failure: 5_000,
        }),
        fn: async () => {
          // A snapshot being downloaded or loaded by the assumeutxo action
          const download = snapshotDownload()
          if (download?.phase === 'loading')
            return {
              message: i18n('Loading the UTXO snapshot…'),
              result: 'loading',
            }
          if (download) {
            const bytes = await bytesOnDisk(
              `${await bitcoindSub.rootfs}${rootDir}${download.dir}`,
            )
            const gib = (n: number) => (n / 1024 ** 3).toFixed(2)
            return {
              message: download.total
                ? i18n(
                    'Downloading the UTXO snapshot: ${done} of ${total} GiB (${percentage}%)',
                    {
                      done: gib(Math.min(bytes, download.total)),
                      total: gib(download.total),
                      percentage: (
                        (Math.min(bytes, download.total) / download.total) *
                        100
                      ).toFixed(1),
                    },
                  )
                : i18n('Downloading the UTXO snapshot: ${done} GiB', {
                    done: gib(bytes),
                  }),
              result: 'loading',
            }
          }
          const rpc = async <T>(...args: string[]): Promise<T | null> => {
            const res = await bitcoindSub.exec([
              ...bitcoinCliArgs({ prune: !!bitcoinConf.prune }),
              '-rpcconnect=127.0.0.1',
              ...args,
            ])
            return res.exitCode === 0 && typeof res.stdout === 'string'
              ? (JSON.parse(res.stdout) as T)
              : null
          }
          const states = await rpc<GetChainstates>('getchainstates')
          if (!states)
            return {
              message: i18n('Bitcoin is starting…'),
              result: 'starting',
            }
          const snapshot = states.chainstates.find(
            (c) => c.snapshot_blockhash && !c.validated,
          )
          // No snapshot chainstate: none was loaded, or it was validated and
          // merged away.
          if (!snapshot?.snapshot_blockhash)
            return {
              message: store.snapshotInUse
                ? i18n('The UTXO snapshot is fully validated')
                : i18n('No UTXO snapshot in use'),
              result: 'success',
            }
          const base = await rpc<{ height: number }>(
            'getblockheader',
            snapshot.snapshot_blockhash,
          )
          const background = states.chainstates.find(
            (c) => !c.snapshot_blockhash,
          )
          // By transactions, not height: early blocks are nearly empty, so a
          // third of the height is a few percent of the work. Height is the
          // fallback.
          let fraction =
            base && base.height > 0
              ? (background?.blocks ?? 0) / base.height
              : 0
          if (background) {
            const [bgTx, baseTx] = await Promise.all(
              [background.bestblockhash, snapshot.snapshot_blockhash].map(
                (hash) =>
                  rpc<{ txcount: number }>('getchaintxstats', '1', hash),
              ),
            )
            if (bgTx && baseTx && baseTx.txcount > 0)
              fraction = bgTx.txcount / baseTx.txcount
          }
          const percentage = (Math.min(fraction, 1) * 100).toFixed(2)
          // The blocks beneath the snapshot are validated only once the
          // snapshot chainstate has caught up with the headers; until then the
          // percentage stands still and looks stuck.
          return {
            message:
              states.headers - snapshot.blocks > 6
                ? i18n(
                    'Validating historical blocks: ${percentage}% (paused until the node reaches the tip)',
                    { percentage },
                  )
                : i18n('Validating historical blocks: ${percentage}%', {
                    percentage,
                  }),
            result: 'loading',
          }
        },
      },
      requires: ['bitcoind'],
    })
    .addOneshot('synced-true', {
      subcontainer: null,
      exec: {
        fn: async () => {
          if (!store.fullySynced) {
            await sdk.notification.create(effects, {
              level: 'success',
              title: i18n('Sync Complete'),
              message: i18n('The blockchain is fully synced.'),
            })
            await storeJson.merge(effects, {
              fullySynced: true,
              snapshotInUse: false,
            })
            // Keep the in-memory guard in sync so a sync-progress dip and
            // recovery within this run doesn't re-fire the notification.
            store.fullySynced = true
            // Reduce dbcache and dbbatchsize after initial sync to free RAM
            await bitcoinConfFile.merge(effects, {
              dbcache: undefined,
              dbbatchsize: undefined,
            })
          }

          return null
        },
      },
      requires: ['sync-progress'],
    })

  const withI2p = withBitcoind.addHealthCheck('i2p', {
    ready: {
      display: 'I2P',
      fn: () => {
        if (!i2pInstalled) {
          return { result: 'disabled', message: i18n('I2P is not installed') }
        }
        if (!i2pRunning) {
          return { result: 'disabled', message: i18n('I2P is not running') }
        }
        if (i2pExcluded) return excludedByOnlynetResult()
        return {
          result: 'success',
          message: externalip?.some((ip) => ip?.includes('.b32.i2p'))
            ? i18n('Inbound and outbound connections')
            : i18n('Outbound only. Add an I2P address to enable inbound.'),
        }
      },
    },
    requires: [],
  })

  // Tor
  const withTor = withI2p.addHealthCheck('tor', {
    ready: {
      display: 'Tor',
      fn: () => {
        if (!torInstalled) {
          return { result: 'disabled', message: i18n('Tor is not installed') }
        }
        if (!torRunning) {
          return { result: 'disabled', message: i18n('Tor is not running') }
        }
        if (onlynetActive && !onlynetList.includes('onion')) {
          return excludedByOnlynetResult()
        }
        return {
          result: 'success',
          message: externalip?.some((ip) => ip?.includes('.onion'))
            ? i18n('Inbound and outbound connections')
            : i18n('Outbound only. Add an onion address to enable inbound.'),
        }
      },
    },
    requires: [],
  })

  // Clearnet
  const withClearnet = withTor.addHealthCheck('clearnet', {
    ready: {
      display: 'Clearnet',
      fn: () => {
        if (
          onlynetActive &&
          !onlynetList.includes('ipv4') &&
          !onlynetList.includes('ipv6')
        ) {
          return excludedByOnlynetResult()
        }
        return {
          result: 'success',
          message: externalip?.some((ip) => ip && !ip.includes('.onion'))
            ? i18n('Inbound and outbound connections')
            : i18n('Outbound only. Publish an IP address to enable inbound.'),
        }
      },
    },
    requires: [],
  })

  // RPC proxy (conditional, enabled when pruning)
  return withClearnet.addDaemon('proxy', async () => {
    if (!bitcoinConf.prune) return null

    const subcontainer = await sdk.SubContainer.eager(
      effects,
      { imageId: 'proxy' },
      bitcoinMounts,
      'proxy-sub',
    )

    // btc-rpc-proxy wants an IP:port for its SOCKS proxies and rejects the
    // bridge hostname, which bitcoind's -onion accepts.
    const osIp = await sdk.getOsIp(effects)
    const viaOsIp = (address: string) =>
      `${osIp}:${new URL(`socks5://${address}`).port}`

    await writeFile(
      `${subcontainer.rootfs}/config.toml`,
      TOML.stringify({
        bitcoind_address: '127.0.0.1',
        bitcoind_port: rpcPortPruned,
        bind_address: '0.0.0.0',
        bind_port: rpcPort,
        cookie_file: rpcCookiePath,
        tor_proxy: viaOsIp(torSocks),
        tor_only: onlynetList.length === 1 && onlynetList[0] === 'onion',
        // Users derived from the two passthrough sources carry no explicit
        // fetch_blocks, so this global switch is what grants them on-demand
        // fetching of pruned blocks over p2p. Without it the proxy forwards
        // every getblock straight to bitcoind.
        default_fetch_blocks: true,
        // Unset, the proxy asks every eligible peer for the same block at once
        // and keeps the first valid answer — N copies of every fetch.
        max_peer_concurrency: 3,
        // Peers reachable only over I2P need I2Pd's SOCKS proxy; the fetcher
        // reaches clearnet and .onion peers on its own.
        ...(!i2pExcluded ? { i2p_proxy: viaOsIp(i2pSocks) } : {}),
        passthrough_rpcauth: `${rootDir}/bitcoin.conf`,
        passthrough_rpccookie: rpcCookiePath,
      }),
    )

    return {
      subcontainer,
      exec: {
        // The verbosity counter starts at Critical, a level the proxy has no
        // call sites for, so unraised it cannot report a failure at all.
        command: [
          '/usr/bin/btc_rpc_proxy',
          '--conf',
          '/config.toml',
          '-vv',
        ] as [string, ...string[]],
      },
      ready: {
        display: i18n('RPC Proxy'),
        fn: () =>
          sdk.healthCheck.checkPortListening(effects, rpcPort, {
            successMessage: i18n('The Bitcoin RPC Proxy is ready'),
            errorMessage: i18n('The Bitcoin RPC Proxy is not ready'),
          }),
      },
      requires: ['bitcoind' as const],
    }
  })
})
