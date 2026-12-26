// Sending and burning a single NFT: shared by an NFT's card on the Tokens tab and a collection's
// child NFTs.

import { TokenSendRequest, type TokenI, type Utxo } from '@cashonize/bch-wallet-lib'
import { useStore } from 'src/stores/store'
import { useIdentitiesStore } from 'src/stores/identitiesStore'
import { useSettingsStore } from 'src/stores/settingsStore'
import { validateTokenRecipientAddress } from 'src/utils/payments/recipientAddress'
import { confirmDialog, confirmSend, notifySending, handleTransactionBroadcastSuccess } from 'src/utils/txHelpers'
import { outpointOf } from 'src/utils/wallet/reservedUtxos'
import { i18n } from 'src/boot/i18n'
const { t } = i18n.global

/**
 * Throws with the reason when the NFT cannot be sent. `onBroadcast` runs as soon as the
 * transaction is out, before anything that can still fail: the place to empty a form, so a late
 * error does not leave a sent NFT looking unsent.
 */
export async function sendNft(nftUtxo: Utxo, destination: string, nftName: string | undefined, iconUrl: string | undefined, onBroadcast: () => void) {
  const store = useStore()
  const settingsStore = useSettingsStore()
  const recipient = validateTokenRecipientAddress(destination, store.wallet.networkPrefix);
  if((store.spendableBalance ?? 0n) < 550n) throw new Error(t('tokenItem.errors.needBchForFee'));
  store.checkTokenUtxosSpendable([nftUtxo]);

  const nftInfo = nftUtxo.token as TokenI;
  const category = nftInfo.category;
  const sendInfo = {
    recipient,
    amount: nftName || 'NFT',
    // a nameless NFT is told apart by the start of its token id, as a nameless token's symbol is
    unit: nftName ? '' : category.slice(0, 8),
    token: { category, iconUrl },
  }
  if (settingsStore.confirmBeforeSending && !await confirmSend(sendInfo)) return

  notifySending();
  const { txId } = await store.spend.send([
    new TokenSendRequest({
      cashaddr: recipient,
      category,
      nft: {
        commitment: nftInfo.nft!.commitment,
        capability: nftInfo.nft!.capability,
      },
    }),
  ], [nftUtxo]);
  onBroadcast();
  let alertMessage = t('tokenItem.alerts.sentNft', { tokenId: category, address: recipient });
  if (nftName) {
    alertMessage = t('tokenItem.alerts.sentNftNamed', { name: nftName, address: recipient });
  }
  await handleTransactionBroadcastSuccess(alertMessage, txId, t('tokenItem.success.transactionSent'), sendInfo);
}

/** Throws with the reason when the NFT cannot be burned */
export async function burnNft(nftUtxo: Utxo) {
  const store = useStore()
  if((store.spendableBalance ?? 0n) < 550n) throw new Error(t('tokenItem.errors.needBchForFee'));
  store.checkTokenUtxosSpendable([nftUtxo]);

  const nftInfo = nftUtxo.token as TokenI;
  const category = nftInfo.category;
  const nftTypeString = nftInfo.nft?.capability == 'minting' ? t('tokenItem.dialogs.burnNft.nftTypeMinting') : t('tokenItem.dialogs.burnNft.nftTypeRegular')
  // a covenant opens for its AuthKey only, so burning that locks what it guards for good
  const isAuthKey = useIdentitiesStore().authKeyOutpoints.includes(outpointOf(nftUtxo));
  const message = isAuthKey
    ? t('tokenItem.dialogs.burnNft.messageAuthKey')
    : t('tokenItem.dialogs.burnNft.message', { nftType: nftTypeString });
  const confirmed = await confirmDialog(
    t('tokenItem.dialogs.burnNft.title'),
    message,
    t('tokenItem.dialogs.burnNft.burnButton'),
    'red'
  )
  if (!confirmed) return

  notifySending();
  const { txId } = await store.spend.tokenBurn(
    {
      category,
      nft: {
        capability: nftInfo.nft!.capability,
        commitment: nftInfo.nft!.commitment,
      },
    },
    "burn", // optional OP_RETURN message
  );
  const displayId = `${category.slice(0, 20)}...${category.slice(-8)}`;
  const alertMessage = t('tokenItem.alerts.burnedNft', { nftType: nftTypeString, tokenId: displayId });
  await handleTransactionBroadcastSuccess(alertMessage, txId, t('tokenItem.success.burnSuccessful'));
}
