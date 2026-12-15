import { sdk } from '../sdk'
import { bitcoinConfFile } from '../fileModels/bitcoin.conf'
import { bitcoinCliArgs, bitcoinMounts, rootDir } from '../utils'
import * as fs from 'fs/promises'
import { createHash } from 'crypto'
import { SubContainer } from '@start9labs/start-sdk'
import { manifest } from '../manifest'
import { storeJson } from '../fileModels/store.json'
import { i18n } from '../i18n'
const { Value, Variants, InputSpec } = sdk

export const snapshotDir = `/tmp/snap`
// A snapshot file starts with its metadata: magic bytes 'utxo' 0xff, a uint16
// version, the 4-byte network magic and the 32-byte hash of the snapshot's
// base block (src/node/utxo_snapshot.h). loadtxoutset rejects the file unless
// the node already has that block's header, so the action reads the hash from
// the file and waits for it. Which snapshots are acceptable is left to
// bitcoind, which checks the hash against its own chainparams.
const SNAPSHOT_MAGIC = Buffer.from([0x75, 0x74, 0x78, 0x6f, 0xff])
const BASE_HASH_OFFSET = 5 + 2 + 4

/**
 * Snapshots known to load in current Bitcoin Knots releases, offered as a
 * convenience. They are suggestions, not a whitelist: any URL or magnet link
 * can be used instead, and bitcoind decides whether the file is acceptable.
 * `size` is only used to show download progress as a percentage.
 */
const knownSnapshots = {
  '976000': {
    size: 9_517_597_408,
    magnet:
      'magnet:?xt=urn:btih:3cf7e4d15841f116856f6f19bf2ac15b1dbae2c3&dn=utxo-976000.dat&xl=9517597408&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce&tr=udp%3A%2F%2Fopen.stealth.si%3A80%2Fannounce&tr=udp%3A%2F%2Ftracker.torrent.eu.org%3A451%2Fannounce&tr=udp%3A%2F%2Fexodus.desync.com%3A6969%2Fannounce',
  },
  '910000': {
    size: 9_637_809_744,
    magnet:
      'magnet:?xt=urn:btih:7019437a2b1530624b100c0795cfc5f90b8322ca&dn=utxo-910000.dat&tr=udp%3A%2F%2Ftracker.openbittorrent.com%3A80&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337&tr=udp%3A%2F%2Ftracker.coppersurfer.tk%3A6969&tr=udp%3A%2F%2Ftracker.leechers-paradise.org%3A6969&tr=udp%3A%2F%2Fexplodie.org%3A6969&tr=udp%3A%2F%2Ftracker.torrent.eu.org%3A451&tr=udp%3A%2F%2Fbitcoin.sprovoost.nl%3A6969',
  },
} as const
type KnownSnapshot = keyof typeof knownSnapshots

async function readSnapshotBaseBlockHash(path: string): Promise<string> {
  const file = await fs.open(path, 'r')
  try {
    const header = Buffer.alloc(BASE_HASH_OFFSET + 32)
    const { bytesRead } = await file.read(header, 0, header.length, 0)
    if (
      bytesRead < header.length ||
      !header.subarray(0, SNAPSHOT_MAGIC.length).equals(SNAPSHOT_MAGIC)
    )
      throw new Error('the downloaded file is not a UTXO snapshot')
    // uint256 is serialized little-endian; RPC shows it byte-reversed.
    return Buffer.from(header.subarray(BASE_HASH_OFFSET))
      .reverse()
      .toString('hex')
  } finally {
    await file.close()
  }
}

/** The downloaded snapshot: the largest file aria2 or curl left behind. */
async function findDownloadedFile(dir: string): Promise<string> {
  let best: { name: string; size: number } | null = null
  for (const name of await fs.readdir(dir)) {
    if (name.endsWith('.aria2') || name.endsWith('.torrent') || name === done)
      continue
    const st = await fs.stat(`${dir}/${name}`)
    if (st.isFile() && (!best || st.size > best.size))
      best = { name, size: st.size }
  }
  if (!best) throw new Error('the download left no file')
  return best.name
}

/** Bytes on disk under a directory: a torrent writes a sparse file. */
export async function bytesOnDisk(dir: string): Promise<number> {
  let total = 0
  for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
    if (name.endsWith('.aria2')) continue
    const st = await fs.stat(`${dir}/${name}`).catch(() => null)
    if (st?.isFile()) total += st.blocks * 512
  }
  return total
}

// Marks a download that finished, so a retry after a failed load doesn't
// fetch the file again.
const done = '.complete'

/**
 * The download in progress, for the Background Validation health check:
 * `dir` is the download's directory in the main volume, `total` the size of
 * a known snapshot (null for any other source).
 */
export type SnapshotDownload = {
  phase: 'downloading' | 'loading'
  dir: string
  total: number | null
}
let download: SnapshotDownload | null = null
export const snapshotDownload = () => download

let assumeutxoSubc: SubContainer<typeof manifest> | null = null
let assumeutxoPromise: Promise<void> | null = null
let retriggerActionMetadata: (() => void) | undefined

const assumeutxoInputSpec = InputSpec.of({
  source: Value.union({
    name: i18n('Snapshot source'),
    description: i18n(
      'A known snapshot downloaded over BitTorrent, or any URL or magnet link. bitcoind only loads a snapshot whose hash is compiled into it, whatever the source.',
    ),
    default: 'known',
    variants: Variants.of({
      known: {
        name: i18n('Known snapshot (BitTorrent)'),
        spec: InputSpec.of({
          snapshot: Value.select({
            name: i18n('Snapshot'),
            description: i18n(
              'The more recent the snapshot, the fewer blocks are left to download and verify after loading it.',
            ),
            default: '976000',
            values: {
              '976000': i18n('Block ${height}', { height: '976,000' }),
              '910000': i18n('Block ${height}', { height: '910,000' }),
            },
          }),
        }),
      },
      url: {
        name: i18n('URL or magnet link'),
        spec: InputSpec.of({
          url: Value.text({
            name: i18n('UTXO Snapshot URL'),
            description: i18n(
              'An http(s) URL of a .dat snapshot or a .torrent, or a magnet link',
            ),
            required: true,
            default: null,
            placeholder: 'https://example.com/utxo-976000.dat',
            inputmode: 'url',
            patterns: [
              {
                regex:
                  '^(https?://\\S+\\.(dat|torrent)(\\?\\S*)?|magnet:\\?\\S*xt=urn:btih:\\S+)$',
                description: i18n(
                  'Must be an http(s) URL ending in .dat or .torrent, or a magnet link',
                ),
              },
            ],
          }),
        }),
      },
    }),
  }),
})

export const assumeutxo = sdk.Action.withInput(
  // id
  'assumeutxo',

  // metadata
  async ({ effects }) => {
    retriggerActionMetadata = effects.constRetry
    const { snapshotInUse, fullySynced } = (await storeJson
      .read()
      .const(effects)) || {
      snapshotInUse: false,
      fullySynced: false,
    }
    return {
      name: i18n('Download UTXO Snapshot (assumeutxo)'),
      description: i18n(
        'assumeutxo is a feature that allows fast bootstrapping of a validating bitcoind instance. It may take some additional time for any blocks between the snapshot blockheight and the tip to be downloaded and validated. While the snapshot is in use the IBD will continue in the background until it validates up to the snapshot blockheight',
      ),
      warning: i18n(
        "While any downloaded snapshot will be checked against a hash that's been hardcoded in source code, this action will download anything at the provided URL to the server - Only download from trusted sources!",
      ),
      allowedStatuses: 'only-running',
      group: null,
      visibility: assumeutxoPromise
        ? { disabled: i18n('Download in progress...') }
        : snapshotInUse
          ? { disabled: i18n('Snapshot in use') }
          : fullySynced
            ? 'hidden'
            : 'enabled',
    }
  },

  assumeutxoInputSpec,

  // A retry opens with the last source, so it resumes the same download.
  async ({ effects }) => {
    const last =
      (await storeJson.read((s) => s.lastSnapshotInput).once()) ?? null
    if (!last) return {}
    if (last.source === 'url' && last.url)
      return {
        source: { selection: 'url' as const, value: { url: last.url } },
      }
    if (last.source in knownSnapshots)
      return {
        source: {
          selection: 'known' as const,
          value: { snapshot: last.source as KnownSnapshot },
        },
      }
    return {}
  },

  // execution function
  async ({ effects, input }) => {
    if (assumeutxoSubc || assumeutxoPromise)
      throw new Error('already in progress')

    const known =
      input.source.selection === 'known'
        ? knownSnapshots[input.source.value.snapshot as KnownSnapshot]
        : null
    const target = known
      ? known.magnet
      : (input.source.value as { url: string }).url.trim()
    const torrent =
      target.startsWith('magnet:') ||
      /\.torrent(\?\S*)?$/.test(target.split('#')[0])
    await storeJson.merge(effects, {
      lastSnapshotInput: {
        source: known
          ? (input.source.value as { snapshot: string }).snapshot
          : 'url',
        url: known ? null : target,
      },
    })
    // One directory per source: a retry with the same source resumes it, and
    // a different source never resumes someone else's partial file.
    const sourceDir = `${snapshotDir}/${createHash('sha256').update(target).digest('hex').slice(0, 16)}`

    assumeutxoSubc = await sdk.SubContainer.eager(
      effects,
      { imageId: 'bitcoind' },
      bitcoinMounts.mountVolume({
        volume: sdk.volumes.main,
        subpath: 'tmp',
        mountpoint: '/tmp',
        readonly: false,
      }),
      'assumeutxo',
    )

    assumeutxoPromise = (async () => {
      const rootfs = await assumeutxoSubc.rootfs
      const hostDir = `${rootfs}${sourceDir}`
      // A partial download is kept for the next attempt to resume, unless the
      // file turned out not to be a snapshot or was loaded.
      let discard = false

      try {
        const conf = (await bitcoinConfFile.read().once())!
        await fs.mkdir(hostDir, { recursive: true })
        // Only this source's download may stay.
        for (const entry of await fs.readdir(`${rootfs}${snapshotDir}`))
          if (`${snapshotDir}/${entry}` !== sourceDir)
            await fs.rm(`${rootfs}${snapshotDir}/${entry}`, {
              recursive: true,
              force: true,
            })

        const finished = await fs
          .access(`${hostDir}/${done}`)
          .then(() => true)
          .catch(() => false)
        if (!finished) {
          console.log(
            `assumeutxo: downloading the snapshot over ${torrent ? 'BitTorrent' : 'http(s)'}`,
          )
          // Neither aria2 nor curl prints progress here, and bitcoind's log
          // would bury it: the Background Validation health check shows it.
          download = {
            phase: 'downloading',
            dir: sourceDir,
            total: known ? known.size : null,
          }

          if (torrent) {
            // aria2 checks every piece against the torrent's hashes and resumes
            // from its control file. Seeding is off: it exits as soon as the
            // file is complete.
            await assumeutxoSubc.execFail(
              [
                'aria2c',
                `--dir=${sourceDir}`,
                '--seed-time=0',
                '--follow-torrent=mem',
                '--file-allocation=none',
                '--auto-file-renaming=false',
                '--allow-overwrite=true',
                '--bt-stop-timeout=1800',
                '--summary-interval=0',
                '--console-log-level=warn',
                '--max-upload-limit=1M',
                target,
              ],
              { timeout: null },
            )
          } else {
            // No overall timeout — a full snapshot legitimately takes hours —
            // so the speed floor is what bounds a wedged transfer.
            await assumeutxoSubc.execFail(
              [
                'curl',
                '-fsSL',
                '--connect-timeout',
                '30',
                '--speed-limit',
                '1024',
                '--speed-time',
                '120',
                '--retry',
                '5',
                '--retry-delay',
                '10',
                '--continue-at',
                '-',
                '-o',
                `${sourceDir}/snapshot.dat`,
                target,
              ],
              { timeout: null },
            )
          }
          await fs.writeFile(`${hostDir}/${done}`, '')
        }
        download = { phase: 'loading', dir: sourceDir, total: null }

        const fileName = await findDownloadedFile(hostDir)
        const baseBlockHash = await readSnapshotBaseBlockHash(
          `${hostDir}/${fileName}`,
        ).catch((e) => {
          discard = true
          throw e
        })
        const cli = (...args: string[]) =>
          assumeutxoSubc!.exec([
            ...bitcoinCliArgs({ prune: !!conf.prune }),
            ...args,
          ])

        // The header chain has caught up with the network when its best header
        // is recent. If the base block's header is still unknown by then, it
        // is not on this chain: waiting longer would not help.
        const headersAtTip = async () => {
          const tips = await cli('getchaintips')
          if (tips.exitCode !== 0) return false
          const best = (
            JSON.parse(String(tips.stdout)) as {
              height: number
              hash: string
            }[]
          ).reduce((a, b) => (b.height > a.height ? b : a))
          const header = await cli('getblockheader', best.hash)
          if (header.exitCode !== 0) return false
          const { time } = JSON.parse(String(header.stdout)) as { time: number }
          return Date.now() / 1000 - time < 2 * 60 * 60
        }

        // Waits for the headers when the action is started on an empty node.
        // If the base block never shows up, loadtxoutset is called anyway and
        // fails with bitcoind's own error.
        const headersDeadline = Date.now() + 6 * 60 * 60 * 1000
        while (
          (await cli('getblockheader', baseBlockHash)).exitCode !== 0 &&
          Date.now() < headersDeadline &&
          !(await headersAtTip())
        )
          await new Promise((resolve) => setTimeout(resolve, 10_000))

        console.log(
          `assumeutxo: loading the snapshot (base block ${baseBlockHash})`,
        )
        await assumeutxoSubc.execFail(
          [
            ...bitcoinCliArgs({ prune: !!conf.prune }),
            '-rpcclienttimeout=0',
            'loadtxoutset',
            `${rootDir}${sourceDir}/${fileName}`,
          ],
          { timeout: null },
        )
        // loadtxoutset has consumed it.
        discard = true
        await storeJson.merge(effects, { snapshotInUse: true })
        console.log('assumeutxo: snapshot loaded')
      } catch (e) {
        console.log('Error downloading snapshot:\n', e)
        await sdk.action.createOwnTask(effects, assumeutxo, 'important', {
          reason: i18n(
            'Previous attempt to download Snapshot failed: ${error}',
            {
              error: e instanceof Error ? e.message : String(e),
            },
          ),
        })
      } finally {
        download = null
        if (discard)
          await fs
            .rm(`${rootfs}${snapshotDir}`, { recursive: true, force: true })
            .catch(console.error)
        await assumeutxoSubc.destroy()
        assumeutxoSubc = null
        assumeutxoPromise = null
        retriggerActionMetadata?.()
      }
    })()

    retriggerActionMetadata?.()

    return {
      version: '1',
      title: i18n('Success'),
      message: i18n(
        'Snapshot download in progress. Upon successful download the snapshot will be loaded as the active chainstate and any blocks between the snapshot blockheight and tip will be downloaded and verified. Blocks from genesis to the snapshot blockheight will continue to be verfied in the background. Once the IBD catches up to the snapshot height the chain will have been fully validated',
      ),
      result: null,
    }
  },
)
