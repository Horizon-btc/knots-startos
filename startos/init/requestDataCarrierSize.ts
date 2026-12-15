import { setDataCarrierSize } from '../actions/config/mempool'
import { bitcoinConfFile } from '../fileModels/bitcoin.conf'
import { i18n } from '../i18n'
import { sdk } from '../sdk'

export const requestDataCarrierSize = sdk.setupOnInit(async (effects, kind) => {
  if (kind !== 'install') return

  const size = await bitcoinConfFile.read((conf) => conf.datacarriersize).once()
  if (size == null) {
    await sdk.action.createOwnTask(effects, setDataCarrierSize, 'critical', {
      reason: i18n(
        'Choose the maximum size of arbitrary data the node will relay and mine.',
      ),
    })
  }
})
