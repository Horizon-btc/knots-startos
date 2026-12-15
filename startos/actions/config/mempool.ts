import {
  bitcoinConfFile,
  dataCarrierSizeOptions,
  fullConfigSpec,
} from '../../fileModels/bitcoin.conf'
import { sdk } from '../../sdk'
import { i18n } from '../../i18n'

export const setDataCarrierSize = sdk.Action.withInput(
  'set-datacarrier-size',
  {
    name: i18n('Set Max Datacarrier Size'),
    description: dataCarrierSizeOptions.description,
    warning: null,
    allowedStatuses: 'any',
    group: i18n('Configuration'),
    visibility: 'hidden',
  },
  sdk.InputSpec.of({
    datacarriersize: sdk.Value.number({
      ...dataCarrierSizeOptions,
      required: true,
    }),
  }),
  async () => {
    const size = await bitcoinConfFile
      .read((conf) => conf.datacarriersize)
      .once()
    return size == null ? null : { datacarriersize: size }
  },
  ({ effects, input }) => bitcoinConfFile.merge(effects, input),
)

export const mempoolConfig = sdk.Action.withInput(
  // id
  'mempool-config',

  // metadata
  async ({ effects }) => ({
    name: i18n('Mempool Settings'),
    description: i18n('Edit the Mempool settings in bitcoin.conf'),
    warning: null,
    allowedStatuses: 'any',
    group: i18n('Configuration'),
    visibility: 'enabled',
  }),

  // form input specification
  fullConfigSpec.filter({
    persistmempool: true,
    maxmempool: true,
    mempoolexpiry: true,
    mempoolfullrbf: true,
    permitbaremultisig: true,
    datacarrier: true,
    datacarriersize: true,
    permitbaredatacarrier: true,
    rejectparasites: true,
    rejecttokens: true,
    rejectdeadbranches: true,
    rejectbpub: true,
    mempoolreplacement: true,
    mempooltruc: true,
    permitbareanchor: true,
    permitephemeral: true,
    minrelaytxfee: true,
    bytespersigop: true,
    bytespersigopstrict: true,
    maxtxlegacysigops: true,
    limitancestorcount: true,
    limitancestorsize: true,
    limitdescendantcount: true,
    limitdescendantsize: true,
    permitbarepubkey: true,
    maxscriptsize: true,
    datacarriercost: true,
    acceptnonstddatacarrier: true,
    dustrelayfee: true,
    acceptunknownwitness: true,
    minrelaycoinblocks: true,
    minrelaymaturity: true,
    blocksonly: true,
  }),

  // optionally pre-fill the input form
  async ({ effects }) => bitcoinConfFile.read().once(),

  // the execution function
  async ({ effects, input }) => bitcoinConfFile.merge(effects, input),
)
