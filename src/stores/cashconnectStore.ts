import { ref, shallowRef } from "vue";
import { defineStore } from "pinia";
import { Dialog, Notify } from "quasar";

// Components.
import CCSessionProposalDialogVue from "src/components/cashconnect/CCSessionProposalDialog.vue";
import CCExecuteActionDialogVue from "src/components/cashconnect/CCExecuteActionDialog.vue";
import CCErrorDialogVue from "src/components/cashconnect/CCErrorDialog.vue";

// Import MainnetJs and CashConnect
import type { WalletType } from "src/interfaces/interfaces"
import { useStore } from "./store"
import { useIdentitiesStore } from "./identitiesStore"
import { outpointOf } from "src/utils/wallet/reservedUtxos"
import { i18n } from 'src/boot/i18n'
const { t } = i18n.global
import {
  type SpendableUTXO,
} from "@cashconnect-js/core/templates";
import {
  type ExecuteActionRequest,
  type ExecuteActionResponse,
  type SessionProposalResponse,
  type SessionCreateRequest,
} from '@cashconnect-js/nostr';
import {
  type WalletSession,
  Wallet,
  derivationPathToCashConnectPath,
  doesActionRequireApproval,
} from "@cashconnect-js/nostr/wallet";

// Import Libauth.
import {
  type Output,
  binToHex,
  hexToBin,
  cashAddressToLockingBytecode,
  deriveHdPath,
  deriveSeedFromBip39Mnemonic,
  deriveHdPrivateNodeFromSeed,
  walletTemplateP2pkhNonHd,
  walletTemplateToCompilerBch,
} from "@bitauth/libauth";
import { outputOfRawTransaction } from "src/utils/dapp/sourceOutput";
import { sessionStoreForChain } from "src/utils/dapp/ccSessionStore";
import { dappsAvailableOn } from "src/utils/wallet/networks";

export const useCashconnectStore = defineStore("cashconnectStore", () => {
  // Accesses the wallet reactively via cross-store ref (mainStore.wallet) inside defineStore setup,
  // which Pinia resolves lazily — so the circular import with store.ts is safe.
  const mainStore = useStore();
  // List of CashConnect sessions.
  // NOTE: This reactive state is synced with CashConnect via the onSessionsUpdated hook.
  const sessions = ref<Record<string, WalletSession>>({});
  // The CashConnect Wallet instance.
  const cashConnectWallet = shallowRef<Wallet | undefined>();
  // The start of the instance above, which a second start() waits for and stop() follows up on,
  // and the wallet it was started for
  let startPromise: Promise<void> | undefined;
  let startedForWallet: WalletType | undefined;
  async function start() {
    // Make sure we don't start CC more than once.
    // Otherwise, we'll register multiple handlers and end up with multiple dialogs.
    // A start still running is waited for, so a caller only goes on once CashConnect is up.
    if (cashConnectWallet.value && startedForWallet === mainStore.wallet) {
      return startPromise;
    }
    // Two quick wallet switches can leave the instance of the wallet in between here, its stop
    // having been handed to a switch that already ran its callbacks
    if (cashConnectWallet.value) {
      await stop();
      if (cashConnectWallet.value) return startPromise;
    }
    // Get the Private Key to use for CashConnect.
    const cashConnectPrivateKey = getCashConnectPrivateKeyForWallet(mainStore.wallet);
    // An instance stopped during its start can still restore sessions after the stop, until the
    // follow-up stop catches them. They belong to the wallet left behind, while these callbacks read
    // the active wallet, so a stopped instance answers nothing.
    function ifCurrent<Args extends unknown[], Result>(callback: (...args: Args) => Result) {
      return (...args: Args): Result => {
        if (cashConnectWallet.value !== instance) throw new Error("This CashConnect instance was stopped");
        return callback(...args);
      };
    }
    // Instantiate CashConnect.
    const instance: Wallet = new Wallet({
      cashConnectPrivateKey: cashConnectPrivateKey,
      store: sessionStoreForChain(cashConnectPrivateKey, activeChain()),
      chain: activeChain(),
      eventCallbacks: {
        onSessionsUpdated: (updatedSessions) => {
          if (cashConnectWallet.value === instance) onSessionsUpdated(updatedSessions);
        },
        onSessionProposal: ifCurrent(onSessionProposal),
        onSessionDelete,
        onExecuteAction: ifCurrent(onExecuteAction),
        // a request refused by a stopped instance would otherwise open an error dialog
        onError: (error: Error) => {
          if (cashConnectWallet.value !== instance) return Promise.resolve();
          return onError(error);
        },
      },
      contextCallbacks: {
        getSourceOutput: ifCurrent(getSourceOutput),
        getSpendableUTXOs: ifCurrent(getSpendableUTXOs),
        getChangeTemplateDirective: ifCurrent(getChangeTemplateDirective),
      },
    });
    cashConnectWallet.value = instance;
    startedForWallet = mainStore.wallet;

    // Start CashConnect service.
    startPromise = instance.start();
    try {
      await startPromise;
    } catch (error) {
      // a failed start is forgotten, so the next wallet initialization starts it again, as
      // WalletConnect's failed init is
      if (cashConnectWallet.value === instance) await stop();
      throw error;
    }
  }
  async function stop() {
    // If already stopped, do nothing.
    if(!cashConnectWallet.value) {
      return;
    }
    // NOTE: This is a bit of a work-around.
    //       When Cashonize resets wallet state, it does a fire-and-forget.
    //       This causes a race-condition whereby CashConnect hasn't finished closing connections yet.
    //       And the `start()` call thinks that the existing instance still exists.
    const cashConnectPrevInstance = cashConnectWallet.value;
    const prevStartPromise = startPromise;
    cashConnectWallet.value = undefined;
    startPromise = undefined;
    startedForWallet = undefined;
    // the sessions are the stopped wallet's, and a wallet that starts no CashConnect (testnet4)
    // must not list them
    sessions.value = {};
    // Stop the CashConnect Wallet service.
    await cashConnectPrevInstance.stop();
    // The library's stop() only stops the sessions a start already restored, and a start still
    // running goes on to restore the rest, so it is stopped again once the start settles. Not
    // awaited, so a wallet switch does not wait on relay connects.
    if (prevStartPromise) {
      void prevStartPromise.catch(() => {})
        .then(() => cashConnectPrevInstance.stop())
        .catch((error: unknown) => console.error("Error stopping CashConnect after its start:", error));
    }
  }
  async function pair(wcUri: string) {
    if (!dappsAvailableOn(mainStore.network)) {
      throw new Error(t('dapp.unavailableOnNetwork', { network: mainStore.network }));
    }
    if(!cashConnectWallet.value) {
      throw new Error(t('cashConnect.notifications.notStarted'));
    }
    // Pair with the service.
    await cashConnectWallet.value.pair(wcUri);
  }
  async function disconnectSession(topicId: string) {
    if(!cashConnectWallet.value) {
      return;
    }
    await cashConnectWallet.value.disconnectSession(topicId);
  }
  //-----------------------------------------------------------------------------
  // Session Hooks
  //-----------------------------------------------------------------------------
  function onSessionsUpdated(
    updatedSessions: Record<string, WalletSession>
  ) {
    sessions.value = updatedSessions;
  }
  async function onSessionProposal(proposal: SessionProposalResponse): Promise<SessionCreateRequest> {
    if (!dappsAvailableOn(mainStore.network)) {
      throw new Error(t('dapp.unavailableOnNetwork', { network: mainStore.network }));
    }
    if (proposal.chain !== activeChain()) {
      throw networkMismatchError(proposal.chain);
    }
    return await new Promise<SessionCreateRequest>((resolve, reject) => {
      Dialog.create({
        component: CCSessionProposalDialogVue,
        componentProps: {
          session: proposal,
        },
      })
        .onOk(() => {
          resolve({
            // NOTE: Not currently used.
            allowedTokens: proposal.allowedTokens,
          });
          Notify.create({
            color: "positive",
            message: t('cashConnect.notifications.sessionApproved'),
          });
        })
        .onCancel(reject)
        .onDismiss(reject);
    });
  }
  function onSessionDelete(dappPubkey: string) {
    console.log("Session deleted", dappPubkey);
  }
  async function onExecuteAction(
    session: WalletSession,
    request: ExecuteActionRequest,
    response: ExecuteActionResponse,
    cancelled: AbortSignal
  ): Promise<void> {
    // Only the active network's sessions are restored; this refuses one from another network regardless.
    if (session.chain !== activeChain()) {
      throw networkMismatchError(session.chain);
    }
    // If this is a request that DOES NOT require approval...
    if (!doesActionRequireApproval(session, request.action)) {
      return;
    }

    // Show a dialog, prompting the user for approval.
    return await new Promise<void>((resolve, reject) => {
      const dialog = Dialog.create({
        component: CCExecuteActionDialogVue,
        componentProps: {
          session,
          request,
          response,
        },
      })
        .onOk(() => {
          resolve();
          Notify.create({
            color: "positive",
            message: t('cashConnect.notifications.successfullySignedTransaction'),
          });
        })
        .onCancel(() => {
          reject(new Error('User cancelled'));
        })
        .onDismiss(() => {
          reject(new Error('User dismissed'));
        });

      // If request is cancelled on the Dapp, hide the dialog.
      cancelled.addEventListener('abort', () => {
        dialog.hide();
        reject(new Error(typeof cancelled.reason === 'string' ? cancelled.reason : 'Dapp cancelled the request'));
      });
    });
  }
  async function onError(error: Error): Promise<void> {
    return await new Promise<void>((resolve) => {
      Dialog.create({
        component: CCErrorDialogVue,
        componentProps: {
          error,
        },
      }).onDismiss(resolve);
    });
  }
  //-----------------------------------------------------------------------------
  // Network/Wallet Hooks
  //-----------------------------------------------------------------------------
  async function getSourceOutput(
    outpointTransactionHash: Uint8Array,
    outpointIndex: number
  ): Promise<Output> {
    const rawTransactionHex = await mainStore.wallet.provider.getRawTransaction(binToHex(outpointTransactionHash));
    return outputOfRawTransaction(rawTransactionHex, outpointIndex);
  }
  async function getSpendableUTXOs(): Promise<Array<SpendableUTXO>> {
    // Create our Libauth P2PKH Compiler for Locking/Unlocking the P2PKH Wallet.
    const compilerP2PKH = walletTemplateToCompilerBch(walletTemplateP2pkhNonHd);
    // Get the UTXOs from the wallet.
    // NOTE: For Mainnet, we need to marry them up with their Private Key later using the wallet's "walletCache".
    // Reserved coins, frozen addresses and AuthKeys are withheld, so a dApp selecting from this list never
    // sees them: CashConnect has no signing check that would see an AuthKey come back.
    const allUtxos = await mainStore.wallet.getUtxos();
    const authKeyOutpoints = useIdentitiesStore().authKeyOutpoints;
    const spendableUtxos = mainStore.filterSpendableUtxos(allUtxos)
      .filter((utxo) => !authKeyOutpoints.includes(outpointOf(utxo)));
    const transformed = spendableUtxos.map((utxo) => {
      // Get the Wallet's Internal Information about this address (we need the Private Key for signing).
      const addressKeyPair = mainStore.wallet.walletCache.get(utxo.address);
      // If the Private Key cannot be retrieved, throw an error.
      if(!addressKeyPair || !addressKeyPair.privateKey) {
        throw new Error(
          t('cashConnect.notifications.privateKeyNotFound', { address: utxo.address })
        );
      }
      // Convert the Address of this UTXO to Locking Bytecode.
      const lockingBytecode = cashAddressToLockingBytecode(utxo.address);
      if (typeof lockingBytecode === "string") {
        throw new Error(t('cashConnect.notifications.failedToConvertCashAddr'));
      }
      // If this UTXO has a token, include it.
      let token: Output["token"] | undefined = undefined;
      if (utxo.token) {
        token = {
          amount: BigInt(utxo.token.amount),
          category: hexToBin(utxo.token.category),
        };

        if (utxo.token?.nft?.capability || utxo.token?.nft?.commitment) {
          token.nft = {
            capability: utxo.token.nft?.capability || "none",
            commitment: hexToBin(utxo.token.nft?.commitment || ""),
          };
        }
      }
      // Convert them into LibAuth Template format for use with the Tx Builder.
      return {
        outpointTransactionHash: hexToBin(utxo.txid),
        outpointIndex: utxo.vout,
        sequenceNumber: 0,
        unlockingBytecode: {
          compiler: compilerP2PKH,
          script: "unlock",
          data: {
            keys: {
              privateKeys: {
                key: addressKeyPair.privateKey,
              },
            },
          },
        },
        sourceOutput: {
          lockingBytecode: lockingBytecode.bytecode,
          valueSatoshis: BigInt(utxo.satoshis),
          ...(utxo.token && {
            token,
          }),
        }
      };
    });
    return transformed;
  }
  // NOTE: This is used to:
  //       1. Provide a sandbox for Consolidation TXs/Category Genesis TXs.
  //       2. Generate a <payoutLockingBytecode> placeholder variable.
  function getChangeTemplateDirective() {
    // Get the change address.
    const changeAddress = mainStore.wallet.getChangeAddress();
    // Get the Private Key for this Change Address.
    const addressKeyPair = mainStore.wallet.walletCache.get(changeAddress);
    // If the Private Key cannot be retrieved, throw an error.
    if(!addressKeyPair || !addressKeyPair.privateKey) {
      throw new Error(
        t('cashConnect.notifications.privateKeyNotFound', { address: changeAddress })
      );
    }
    // Create a P2PKH Template.
    const compiler = walletTemplateToCompilerBch(walletTemplateP2pkhNonHd);
    // Set the data for this template.
    const data = {
      keys: {
        privateKeys: {
          key: addressKeyPair.privateKey,
        },
      },
    };
    // Return the lock and unlock directives.
    return {
      lock: {
        compiler,
        data,
        script: 'lock',
      },
      unlock: {
        compiler,
        data,
        script: 'unlock',
      },
      // Use 1000 sats for the change output (which is more than safe for P2PKH wallets).
      fee: 1000n,
    }
  }
  //-----------------------------------------------------------------------------
  // Utils
  //-----------------------------------------------------------------------------
  // dApps name their chain by its address prefix
  function activeChain(): string {
    return mainStore.wallet.networkPrefix;
  }
  function networkMismatchError(chain: WalletSession["chain"]) {
    // Cashonize UI uses "Mainnet" and "Chipnet" to identify networks.
    if (chain === 'bitcoincash') {
      return new Error(t('cashConnect.notifications.networkMismatch', { network: 'Mainnet' }));
    }
    return new Error(t('cashConnect.notifications.networkMismatchChipnet', { network: 'Chipnet' }));
  }
  function getCashConnectPrivateKeyForWallet(wallet: WalletType) {
    // If this is a single address (WIF) wallet, we just use the WIF's Private Key.
    if('privateKey' in wallet) {
      return wallet.privateKey;
    }
    // If this is a HD Wallet, we use the Wallet's Derivation Path, but replace the purpose with 5001 (CashConnect).
    if('mnemonic' in wallet) {
      // Derive the seed and HDNode from the Wallet's mnemonic.
      const seed = deriveSeedFromBip39Mnemonic(wallet.mnemonic);
      const hdNode = deriveHdPrivateNodeFromSeed(seed);
      if(!hdNode) {
        throw new Error(
          t('cashConnect.notifications.failedToDeriveHdNode')
        );
      }
      // Take the existing derivation, but set the 'purpose' to 5001 (CashConnectV1).
      // NOTE: We put CashConnect on its own derivation to improve security and keep it detached from other Wallet UTXOs.
      //       I.e. We deliberately keep CashConnect in the dark about the top-level mnemonic to enhance security.
      // NOTE: It is important we don't make assumptions (i.e. hard-code the path) here:
      //       If we do this, we could get conflicting CashConnect instances due to the "account" part of the standard derivation paths.
      const cashConnectPath = derivationPathToCashConnectPath(wallet.derivation);
      // Derive the master key for CashConnect.
      const masterKeyNode = deriveHdPath(hdNode, cashConnectPath);
      // Return the master private key.
      return masterKeyNode.privateKey;
    }
    throw new Error(
      t('cashConnect.notifications.walletTypeNotSupported')
    );
  }
  //-----------------------------------------------------------------------------
  // Expose
  //-----------------------------------------------------------------------------
  return {
    // Methods
    start,
    stop,
    pair,
    disconnectSession,
    // Properties
    cashConnectWallet,
    sessions,
  };
});
