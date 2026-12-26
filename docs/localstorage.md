# localStorage

What the app persists itself, and how the keys are laid out. IndexedDB belongs to the libraries
(wallet keys, electrum caches, WalletConnect's session state): `docs/indexeddb.md`. Read this
before adding a key, or anything stored per wallet.

## Rules

**One key per thing, JSON where it is more than a string.** The app's own localStorage is trusted
and read with a cast, not schema-checked.

**Tabs share it, nothing else.** In the web wallet every tab reads and writes the same keys with no
sync between them, so a write to a shared key re-reads it first and changes only its own entry, and
a read trusts the copy loaded at wallet activation (see Concurrency in `AGENTS.md`).

**Everything per wallet is keyed by name, and names are reused.** A new wallet can take the name of
a deleted one, so deleting a wallet removes its data on every network (`store.deleteWallet`). A new
per-wallet key gets a `remove…(walletName)` that loops `appNetworks` and is called from there; data
kept as entries of a shared key (the WalletConnect and WizardConnect records) is removed entry by
entry. CashConnect's sessions are the exception: keyed by the wallet's identity key rather than its
name, they stay, and a new wallet under the name does not inherit them. Deleting all wallets clears
localStorage entirely.

**A full localStorage is handled per write.** The caches (the transaction index, `cachedFetch`,
remembered token decimals) drop the write and carry on. A reservation that cannot be saved fails its
action, so a coin never looks held back while it is spendable. Other writes throw to their caller.

## What is stored

**Settings**: one key each, read in `settingsStore.ts` and written where they are changed. The
per-network ones carry the network in the name, though not uniformly (`electrum-mainnet`,
`explorerMainnet`, `cauldronIndexer` for mainnet): the key maps at the top of `settingsStore.ts` are
the list. `hiddenTokens` and `featuredTokens` are one list for all wallets. The app lock keeps its
PIN record, attempt count and biometrics choice under `appLock*` (`appLockStore.ts`).

**Which wallet is open**: `activeWalletName` and `network`. Beside it, a few one-off states:
`pwaInstalled`, `androidBackupNotice`, `plausible_ignore` for opting out of the visit count, and
`devSkipChainCheck` in dev builds (`development.md`).

**Per wallet, all networks together**: `walletMetadata` (the wallet type and creation date) and
`walletBackupStatus`, each one object keyed by wallet name.

**Per wallet, per network**, as `<kind>-<network>-<walletName>`:

| Kind | What |
|---|---|
| `txNotes` | the user's notes on transactions |
| `dappActivity`, `dappActivitySeen` | the dApp activity log, and how much of it was seen |
| `addressMarks`, `addressLabels`, `frozenAddresses`, `pinnedAddresses` | the address page's marks, labels, freezes and pins |
| `utxoLabels` | labels on coins |
| `reservedUtxos` | the outpoints held back from spending, and for what |
| `flipstarterPledges` | signed pledges, by the outpoint they reserve |
| `identities`, `dismissedIdentities`, `unseenIdentities`, `watchedIdentities`, `identityAuthKeys`, `identityCleanups` | the identity lists (`utils/tools/identityLists.ts`) |
| `identityBaselines`, `identityUpdates` | each identity as last seen, and the updates not yet marked seen |
| `transactionIndex` | the few history transactions identity detection and the portfolio read, so an open decodes only what is new |

**dApp sessions**: `walletConnectSessionWallets` (the wallet each WalletConnect session was approved
with), `auto-approve` (per WalletConnect session), `wizardConnectUris` and `wizardConnectDappInfo`.
CashConnect's sessions are written by its library under keys starting with `bch-cc-v1:`, namespaced
per wallet identity key.

**Shared by all wallets**:
- `tokenDecimals-<network>`: the decimals of every token whose metadata has loaded (`docs/token-metadata.md`);
- `cachedFetch-<hash>`: fetched token metadata, used for 7 days, and Cauldron prices, used for 5 minutes (`cachedFetch`);
- `electrumLastGood-<network>`: the server the automatic mode last connected to.
