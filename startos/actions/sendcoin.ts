import { bitcoinConfFile } from '../fileModels/bitcoin.conf'
import { sdk } from '../sdk'
import {
  bitcoinMounts,
  ensureWalletLoaded,
  getSelectedWallet,
  rpcArgs,
} from '../utils'
import { i18n } from '../i18n'

const { InputSpec, Value } = sdk

const inputSpec = InputSpec.of({
  address: Value.dynamicText(async ({ effects }) => ({
    name: i18n('Address'),
    description: i18n('The Bitcoin address you want to send the funds.'),
    required: true,
    default: null,
    patterns: [
      {
        regex: '^[a-zA-Z0-9]+$',
        description: i18n('Must be alphanumeric.'),
      },
    ],
  })),
  amount: Value.dynamicText(async ({ effects }) => ({
    name: i18n('Amount'),
    description: i18n('Amount of the transaction. (in BTC)'),
    required: true,
    default: null,
  })),
  fee: Value.dynamicText(async ({ effects }) => ({
    name: i18n('Fee'),
    description: i18n(
      'Fees in sat/vbytes you want to pay for the transaction.',
    ),
    required: true,
    default: null,
  })),
})

export const sendCoin = sdk.Action.withInput(
  // id
  'send-coin',

  // metadata
  async ({ effects }) => {
    const conf = (await bitcoinConfFile.read().const(effects))!

    return {
      name: i18n('Send Coins'),
      description: i18n('Send coins to a Bitcoin address.'),
      warning: null,
      allowedStatuses: 'only-running',
      group: i18n('Wallet'),
      visibility: !conf?.raw?.disablewallet
        ? 'enabled'
        : { disabled: i18n('Wallet is disabled') },
    }
  },

  // input spec
  inputSpec,

  // optionally pre-fill form
  async ({ effects }) => ({}),

  // execution function
  async ({ effects, input }) => {
    const { address, amount, fee } = input

    const mountpoint = '/scripts'

    const conf = (await bitcoinConfFile.read().const(effects))!
    const wallet = await getSelectedWallet()

    const res = await sdk.SubContainer.withTemp(
      effects,
      { imageId: 'bitcoind' },
      bitcoinMounts.mountAssets({ subpath: null, mountpoint }),
      'sendcoin',
      async (subc) => {
        await ensureWalletLoaded(subc, { prune: !!conf.prune, wallet })

        return await subc.execFail([
          'bitcoin-cli',
          ...rpcArgs({ prune: !!conf.prune, wallet }),
          '-named',
          'sendtoaddress',
          `address=${address}`,
          `amount=${amount}`,
          `fee_rate=${fee}`,
        ])
      },
    )

    return {
      version: '1',
      title: i18n('Success'),
      message: `TXID: ${res.stdout as string}`,
      result: null,
    }
  },
)
