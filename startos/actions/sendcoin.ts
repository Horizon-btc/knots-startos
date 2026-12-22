import { bitcoinConfFile } from '../fileModels/bitcoin.conf'
import { sdk } from '../sdk'
import {
  bitcoinMounts,
  ensureWalletLoaded,
  getSelectedWallet,
  rpcArgs,
  walletLabel,
  walletSendFee,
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
    description: i18n('Amount to send, in BTC, with up to 8 decimal places.'),
    required: true,
    default: null,
    patterns: [
      {
        regex: '^(?=.*[1-9])[0-9]{1,8}(\\.[0-9]{1,8})?$',
        description: i18n(
          'Must be an amount greater than 0, with up to 8 decimal places.',
        ),
      },
    ],
  })),
  fee: walletSendFee,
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
      warning: i18n(
        'Sends funds from wallet ${wallet} on this node. A sent transaction cannot be reversed: check the address and amount before you submit.',
        { wallet: walletLabel(await getSelectedWallet(effects)) },
      ),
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

    const wallet = await getSelectedWallet()

    const res = await sdk.SubContainer.withTemp(
      effects,
      { imageId: 'bitcoind' },
      bitcoinMounts.mountAssets({ subpath: null, mountpoint }),
      'sendcoin',
      async (subc) => {
        await ensureWalletLoaded(subc, { wallet })

        return await subc.execFail([
          'bitcoin-cli',
          ...rpcArgs({ wallet }),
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
