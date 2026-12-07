import type { Output } from "@bitauth/libauth";
import type { ExtensionRegistry, ElectrumClient } from "./types";
import type { IdentitySnapshot } from "../bcmr-v2.schema";

import { fetchLoanState } from "./paryonusd";

export const extensions: ExtensionRegistry = {
  paryonusd: {
    fetchLoanState,
  },
};

/**
 * Invoke extensions declared in a BCMR identity
 *
 * Extensions are called in order and can modify the UTXO before NFT parsing.
 * Common use case: Fetch on-chain data and transplant into UTXO commitment.
 */
export async function invokeExtensions(
  utxo: Output,
  identitySnapshot: IdentitySnapshot,
  electrumClient: ElectrumClient,
  networkPrefix: string,
): Promise<Output> {
  if (!identitySnapshot.extensions) {
    return utxo;
  }

  let modifiedUtxo = utxo;

  for (const [extensionName, extensionConfig] of Object.entries(
    identitySnapshot.extensions,
  )) {
    const extensionHandlers = extensions[extensionName];
    if (!extensionHandlers) {
      console.warn(`Unknown extension: ${extensionName}`);
      continue;
    }

    for (const methodName of Object.keys(extensionConfig as object)) {
      const handler = extensionHandlers[methodName];
      if (!handler) {
        console.warn(`Unknown method ${methodName} in extension ${extensionName}`);
        continue;
      }

      console.log(`Invoking extension: ${extensionName}.${methodName}`);

      try {
        modifiedUtxo = await handler(
          modifiedUtxo,
          identitySnapshot,
          electrumClient,
          networkPrefix,
        );
      } catch (error) {
        console.error(`Error invoking extension ${extensionName}.${methodName}:`, error);
        // Continue with unmodified UTXO on error
      }
    }
  }

  return modifiedUtxo;
}
