// Validation of an address the user typed, pasted or scanned into a recipient field.
//
// This is the localized layer over the cashaddr primitives in addressValidation, which stay
// message-free and take their error strings as an argument.

import { decodeCashAddress } from "@bitauth/libauth"
import { addressFromUri } from 'src/utils/payments/bip21';
import { isLegacyAddress, normalizeCashAddressForNetwork } from 'src/utils/addressValidation';
import { i18n } from 'src/boot/i18n'
const { t } = i18n.global

/** Reason a scanned code cannot be used as a recipient, or undefined when it can */
export function getCashAddressScanError(content: string, networkPrefix: string) {
  const address = addressFromUri(content);
  if (isLegacyAddress(address)) return t('wallet.errors.legacyAddress');
  const decoded = decodeCashAddress(address);
  if (typeof decoded === "string" || decoded.prefix !== networkPrefix) {
    return t('tokenItem.errors.notCashaddress');
  }
}

function validateAddress(destinationAddr: string, networkPrefix: string, requireTokenSupport: boolean) {
  if(!destinationAddr) throw new Error(t('tokenItem.errors.noDestination'));
  const { address, decodedAddress } = normalizeCashAddressForNetwork(destinationAddr, networkPrefix, {
    invalidAddress: t('tokenItem.errors.invalidAddress'),
    wrongNetwork: t('tokenItem.errors.notCashaddress'),
    legacyAddress: t('wallet.errors.legacyAddress'),
  });
  if(requireTokenSupport){
    const supportsTokens = (decodedAddress.type === 'p2pkhWithTokens' || decodedAddress.type === 'p2shWithTokens');
    if(!supportsTokens) throw new Error(t('tokenItem.errors.notTokenAddress'));
  }
  return address;
}

/** For outputs that carry no token, where a plain address is a valid destination */
export function validateRecipientAddress(destinationAddr: string, networkPrefix: string) {
  return validateAddress(destinationAddr, networkPrefix, false);
}

/**
 * For outputs that carry a token. Insisting on a token-aware address does not change where the
 * tokens land, both address forms lock to the same script, but it is how the recipient signals
 * their wallet understands tokens rather than spending the UTXO as plain BCH.
 */
export function validateTokenRecipientAddress(destinationAddr: string, networkPrefix: string) {
  return validateAddress(destinationAddr, networkPrefix, true);
}

/**
 * Whether the recipient as typed is a valid address in its plain form, which a token send refuses:
 * the send form says so while the address is filled in, before any amount or tap on Send.
 */
export function isAddressWithoutTokenSupport(destinationAddr: string, networkPrefix: string) {
  try {
    const { decodedAddress } = normalizeCashAddressForNetwork(destinationAddr, networkPrefix, {
      invalidAddress: '', wrongNetwork: '', legacyAddress: '',
    });
    return decodedAddress.type === 'p2pkh' || decodedAddress.type === 'p2sh';
  } catch {
    // an address that does not decode is refused on Send with its own reason
    return false;
  }
}

/**
 * Whether the recipient as typed is an address of this wallet, which mostly means the user's own
 * receive address was pasted instead of the recipient's. An HD wallet knows only the addresses it
 * has derived, so false says nothing.
 */
export function isOwnAddress(destinationAddr: string, networkPrefix: string, ownsAddress: (address: string) => boolean) {
  try {
    // checked against the network first: an own address under another network's prefix is not one
    const { address } = normalizeCashAddressForNetwork(addressFromUri(destinationAddr), networkPrefix, {
      invalidAddress: '', wrongNetwork: '',
    });
    return ownsAddress(address);
  } catch {
    return false;
  }
}
