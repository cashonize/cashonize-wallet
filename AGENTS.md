# AGENTS.md

This file provides guidance to AI coding agents working with code in this repository.

## Project Overview

Cashonize is a Bitcoin Cash (BCH) wallet supporting CashTokens, WalletConnect, CashConnect and WizardConnect. Built with Quasar Framework and TypeScript. Uses Vue 3 Composition API (`<script setup>`) and Pinia for state management. Targets multiple platforms: web (SPA), desktop (Electron), and mobile (Capacitor).

## Commands

Uses pnpm (v11). Config (overrides, supply-chain hardening, build-script allowlist) lives in `pnpm-workspace.yaml`.

```bash
pnpm dev                   # Start development server (opens browser)
pnpm build                 # Production build (generates dist/stats.html bundle analysis)
pnpm lint                  # ESLint check
pnpm test                  # Run vitest tests
pnpm test:coverage         # Run vitest once with coverage of src/*.ts
pnpm check:i18n            # Locale files: duplicate keys, key parity, placeholders
pnpm exec vue-tsc --noEmit # Type check (Vue projects use vue-tsc, not plain tsc)
```

## Architecture

### The Model
A wallet is a set of keys, and the keys decide which coins are its own. Those coins are `walletUtxos`: a snapshot cached from electrum, never the source of truth.

Everything else is built on that one set. Facts get attached to the coins, from outside (token metadata, prices, authchain position) and from the app (labels, notes, reservations). Every page is a view of the annotated set: the balance sums it, the token list groups it by category, the identities page filters it to authheads. Every spend picks a subset of it and defines the outputs.

Reservations split the set into what the wallet may spend and what it holds back for a feature: an identity's UTXO, a pledged coin.

### State Management (Pinia Stores)
- **store.ts**: Main wallet state - `_wallet` (mutable ref), `wallet` (computed, throws if null), balance, UTXOs, token list, BCMR registries. Handles wallet initialization, network switching, transaction watching.
- **settingsStore.ts**: User preferences persisted to localStorage - currency, dark mode, electrum servers, per-wallet backup status, auto-approve settings for WalletConnect.
- **walletconnectStore.ts** / **cashconnectStore.ts**: dApp connection protocol handlers. Access the wallet via Pinia cross-store ref (`useStore()` inside `defineStore` setup).
- `_wallet` is a `shallowRef`: bch-wallet-lib owns the wallet's internal state, so only swapping wallets is reactive, not changes inside the wallet object. Reactive code reading wallet internals depends on `walletUtxos` instead, which is why `store.walletHasAddress()` exists next to `store.wallet.hasAddress()`.
- Spending goes through `store.spend.*` rather than `store.wallet.*`, so the library's coin selection is always narrowed to `spendableUtxos`: the wallet's utxos minus the reserved outpoints and the coins on frozen addresses, BCH and token coins alike (`utils/wallet/reservedUtxos.ts`). A reservation is local to this app; another wallet on the same keys can still spend the coin. A dApp-built transaction is judged against the reservations at signing (`utils/dapp/reservedInputs.ts`): a pledged or frozen coin, or one on a frozen address, refuses, an AuthKey is signed when the same NFT comes back, and an identity UTXO refuses unless the `allowDappIdentitySpends` user option is on, and even then only when the authchain continues at an output of this wallet.
- **identitiesStore.ts**: the identities the wallet follows and everything resolved about them; reads the wallet and its coins from store.ts, which keeps the reservations that hold an authhead back.
- **portfolioStore.ts**: the DeFi positions only the portfolio view shows (Cauldron pools, Badgers.cash locks, TapSwap listings, hodl contracts), looked up when the view asks; reads the wallet, its keys and its history from store.ts.

### Multi-Wallet Support
- Wallets stored in IndexedDB via the library's `IndexedDBProvider` from `bch-wallet-lib/indexeddb` (databases: "bitcoincash" for mainnet, "bchtest" for chipnet, whose wallet ids say `testnet`, and "bchtest4" for testnet4, which the app registers with the library). Each wallet lives on one network; older wallets also have a tied chipnet copy with the same keys. Everything per network goes over the network list in `utils/wallet/networks.ts`, and a network only gets the features it has a backend for. See `docs/indexeddb.md`
- `activeWalletName` persisted in localStorage

### Concurrency
Only the web (SPA) target can run several live instances at once: browser tabs share localStorage and IndexedDB but nothing in memory (so a dApp request can raise dialogs in every open tab). There is no cross-tab sync: writes to a shared key re-read it first and change only their own entry, and reads trust the copy loaded at wallet activation, so another tab's writes stay invisible until reload. Electron and Android are single-instance by construction.

Regardless of app instances, the same wallet can be live elsewhere (other devices, other wallet software), so on-chain state can change at any moment: in-memory UTXOs, balance and history are a cache, not a source of truth, and flows holding utxo state across user interaction must tolerate it going stale.

### bch-wallet-lib (Core Wallet Library)

The wallet functionality is powered by `bch-wallet-lib`, continued from mainnet-js 4 (`next`) with Cashonize as its first user, built on `@bitauth/libauth` for cryptographic primitives and transaction building, and `@electrum-cash/network` for blockchain data fetching from Electrum servers. It keeps mainnet-js 3.1.7's storage format, so existing wallets load unchanged.

- Single-address wallets: `Wallet`, HD wallets: `HDWallet`, made for a test network with the network passed (`{ network }`); HD address/key management goes through a `walletCache`
- The wallet type (`WalletType`) is the union of the two classes
- `settingsStore.getWalletType(walletName)` returns `'hd'` or `'single'` to distinguish wallet types
- Named wallets persist to IndexedDB (see Multi-Wallet Support)
- The library builds every ordinary send: coin selection, fees and change outputs are its call, not the app's. dApp-supplied transactions are the exception: a shortcoming of the WalletConnect/WizardConnect protocols is that the dApp builds the transaction and the wallet only signs it, against libauth directly in `utils/dapp/wcSigning.ts` / `wizSigning.ts`. A signature commits to what an input spends only for its own input unless it takes SIGHASH_UTXOS, so both sign every wallet input with it (`utils/dapp/signInput.ts`).
- The app overrides several library defaults. Those in `store.ts` must be applied before the first wallet is constructed, since HD wallets start address discovery during construction; the rest follow a user action instead.
- Errors are typed `Error` subclasses, told apart with `instanceof`, never by message.
- Repo: https://github.com/cashonize/bch-wallet-lib

### Other Key Dependencies
- **@bitauth/libauth**: Cryptographic primitives, transaction encoding (https://libauth.org/)
- **@electrum-cash/network**: Electrum client used under bch-wallet-lib (https://gitlab.com/electrum-cash/network)
- **@reown/walletkit**: WalletConnect integration (wraps @walletconnect/* packages). Uses BCH-specific payloads per the WC2-BCH spec: https://github.com/mainnet-pat/wc2-bch-bcr
- **@cashconnect-js/core** & **@cashconnect-js/nostr**: CashConnect protocol for BCH-native dApp connections. Docs: https://cashconnect.developers.cash/ — Repo: https://gitlab.com/cashconnect-js/cashconnect-js
- **@wizardconnect/core** & **@wizardconnect/wallet**: WizardConnect protocol for BCH HD-wallet dApp connections. Repo: https://gitlab.com/riftenlabs/lib/wizardconnect

### Persistent Storage
- **IndexedDB** belongs to the libraries: bch-wallet-lib keeps wallet key material there (see Multi-Wallet Support) along with its electrum-history and HD-address caches, and WalletConnect keeps its session state there.
- **localStorage** holds everything the app persists itself: the settings, which wallet is open, each wallet's private data per network (notes, labels, reservations, identity lists, dApp activity), dApp session bookkeeping, and caches shared by all wallets (fetched metadata, token decimals). Keys, layout and rules: `docs/localstorage.md`.

### Direct IndexedDB Access
Wallet ids, deletes and pruning the caches of deleted wallets go through the library (`utils/wallet/dbUtils.ts`). The settings menu's cache-size and delete-all flows are still raw IndexedDB, and there we have to keep matching the library's versions, store names and key formats, and mistakes fail silently: opening a database that does not exist yet creates it, and the library finding it already there never runs its own setup.

### Electrum Connections
The library keeps the `@electrum-cash/web-socket` connection alive across visibility changes (tab switches, app backgrounding, window minimizing) rather than disconnecting/reconnecting. Safari and iOS still kill idle WebSockets in backgrounded tabs regardless, so a connection can come back stale; the library reconnects on the actual failure, not on the visibility change.

### Electrum Trust Model
Blockchain data comes from one electrum server at a time and is not verified. `@electrum-cash/network` is a single-server client with no cluster or SPV support, so balance, history, confirmations and block height are that server's claims rather than anything the wallet checks, and they are cached to IndexedDB. The one sanity check is the tip's age on mainnet: a newest block hours old means the server stopped following the chain, and the wallet warns (`staleTipHours` in `utils/utils.ts`).

Which server that is depends on the network's mode (`utils/wallet/electrumServers.ts`): automatic and preferred hand a short curated list to the library's `createFailoverProvider`, which moves to the next server when the one in use stays lost or its tip goes stale; single pins one server and never contacts another. Every server failed over to sees the wallet's addresses, which is why the list stays curated; the switching rules and their reasoning are in bch-wallet-lib's `docs/electrum-failover.md`.

### Chaingraph
Chaingraph is a secondary blockchain indexer next to electrum, a GraphQL (Hasura) service that allows arbitrary queries. Electrum answers about addresses the wallet knows and cannot follow an authchain to its head in one request, so identity resolution runs on Chaingraph when an instance is configured for the network, with a link-by-link walk over electrum as the fallback (`utils/tools/electrumAuthchain.ts`, its limits in `docs/bcmr-identities.md`). Everything else, spending, balances and the reading of the wallet's own history, stays on electrum alone. Chaingraph is new in production use, with few public instances that may not be stable or scale, so its lookups are batched and capped per wallet open, and a failure lands on the page that wanted the answer rather than failing the wallet.

Every backend the app talks to is one user-swappable server: electrum and the Chaingraph instance (both per network), the BCMR and Cauldron indexers, the IPFS gateway and the exchange rate provider all live in settingsStore, selectable in the advanced settings from predefined choices plus, for most, a custom URL. The one exception is the price chart, whose history is always CoinGecko's (`utils/priceHistory.ts`), fetched only while the chart is open.

The Chaingraph queries live in `src/queryChainGraph.ts`, typed from the schema with gql.tada (`src/chainGraphSchema.ts`, over a committed introspection in `src/generated/`). Two limits shape them: the introspection carries no field arguments, so `where`, `order_by` and `limit` are not type-checked; and the default instance caps any selection at 1,000 rows, nested ones included, silently, so anything that grows with a chain or a wallet's history is paged or narrowed on the server.

### CashConnect Transport
CashConnect communicates over a Nostr relay (default `wss://nostr.infra.cash`). The relay is store-and-forward with per-message TTLs, so dApp and wallet don't need to be online at the same time — a session survives either side going offline (short-lived messages like balance pushes simply expire rather than being replayed). Sessions persist in localStorage, namespaced per wallet identity key, which a seed shares across networks, so the app's session store hands the library's `start()` only the active network's sessions; the app's `cashconnectStore.stop()` stops the service without un-pairing.

### WizardConnect
WizardConnect connects HD wallets to dApps over Nostr relays (`wiz:` URIs); the transport is fully encapsulated in @wizardconnect/core, so no separate nostr dependencies are needed. The wallet shares chain-level xpubs (receive/change/defi) so dApps derive addresses locally; the only interactive request is transaction signing, which MUST use `SIGHASH_ALL | SIGHASH_UTXOS | SIGHASH_FORKID` (see `wizSigning.ts`). The sign dialog marks the wallet's own inputs and outputs through the request's paths, since the wallet tracks the receive and change chains only. HD wallets only; single-address wallets get a clear error on pairing.

### dApp Sessions and Wallet Switches
A dApp session belongs to the wallet and network it was paired with, and is kept across a wallet switch: it is served only while that wallet is open, and resumes when the wallet is opened again. WalletConnect is the odd one out, since WalletKit is one instance for the whole app (its `Core` is a singleton), so the app records each session's wallet itself and fixes the wallet per request rather than per instance. How each protocol does it, and the limits: `docs/dapp-sessions.md`.

### Token Metadata (BCMR)
BCMR (Bitcoin Cash Metadata Registries) is the metadata standard for authchain identities on BCH, tokens being the common case; the rest is under Authchain Identities. Spec: https://github.com/bitjson/chip-bcmr

Cashonize fetches token metadata from the Paytaca BCMR indexer (https://github.com/paytaca/bcmr-indexer) rather than importing full BCMR registry files. The `fetchTokenMetadata` function in `storeUtils.ts` handles this, and the codebase operates on the indexer's response types (`BcmrTokenMetadata`) directly, not full BCMR `Registry` objects. Like blockchain data (see Electrum Trust Model), token metadata is trusted as served: the token displays do not resolve or verify on-chain registries themselves. The indexer indexes token identities only (its identity records root at a token genesis and every route is keyed by category), so a BCH-only identity never enters it; the identities page resolves and verifies any identity's registry from its own publication instead, see Authchain Identities. The setting is therefore the "token metadata indexer" (`tokenMetadataIndexer` in code, with the old `bcmrIndexer*` localStorage keys kept as they are).

Metadata arrives after the coins and transactions it describes, and can fail on its own. A view lets it fill in or holds an amount back, but a typed token amount is only read with decimals the wallet knows: `store.getTokenDecimals` is the one source, and a form refuses while it is undefined rather than reading 0. The rule, the lookup outcomes and the flows it covers: `docs/token-metadata.md`.

### Parsable NFTs
When the indexer returns `nft_type: "parsable"` with `token.nfts` parse info (bytecode, types, fields), the wallet runs the parsing bytecode locally in a libauth VM to extract and display structured data from NFT commitments.

The parsing engine is `src/parsing/nftParsing.ts` (`NftParseInfo`, `parseNft`), with its own parse-info types; `src/parsing/bcmr-v2.schema.ts` supplies the `IdentitySnapshot` the extensions receive.

A few collections whose registries carry no parse info get a stand-in in `src/parsing/`: Emerald DAO keycards and HoneyBadgers. Parse info a registry does publish takes precedence.

### BCMR Extensions
BCMR identities can declare `extensions` — named plugins that modify a UTXO before NFT parsing. Extensions are registered in `src/parsing/extensions/index.ts` and invoked by the store's `parseNftCommitment` method. The main extension is ParyonUSD (`paryonusd.ts`), which fetches the live on-chain loan state for loan-key NFTs.

### Authchain Identities
A BCMR identity is an authchain: the lineage of output 0 from the authbase, whose latest unspent output 0 is the identity UTXO. Holding that UTXO is holding the identity, and metadata binds to the chain through `BCMR` publication outputs, each committing to the hash of a registry file hosted off-chain. The spec's identities are not only tokens, which is why the code branches on whether a chain carries one.

Two invariants: resolution is forward only, authbase to authhead, and an authbase is never derived backward from a UTXO, since every transaction is one. And every identity operation is the same shape, the old identity UTXO in and the new one at output 0, spent through `store.spend.spendAuthUtxo` so the reservations narrow the pool.

`utils/tools/authchainIdentity.ts` carries the chain and its operations, `stores/identitiesStore.ts` the lists, resolves and reservations. The rest of the file map, how identities reach the page, what is trusted versus verified, the limits of discovery, and what is spec versus Studio convention: `docs/bcmr-identities.md`.

### AuthGuard and AuthKeys
An identity can keep its authhead in an AuthGuard covenant instead of in a wallet, with the authority to spend it tokenized as an "AuthKey" NFT (the AuthGuard standard, which CashTokens Studio implements). A guarded identity is recognised by deriving the covenant from every category that could open it, the AuthKeys this wallet holds included, and comparing that with the authhead's locking bytecode (`utils/tools/authGuard.ts`).

An AuthKey's category is its own: the standard's genesis spends the identity's authbase and the AuthKey's in one transaction, so the two chains merge there and share every link after. A chain resolved from an AuthKey therefore ends at the identity's authhead, and the wallet lists the identity, never the AuthKey's category. An AuthKey is held back the way an identity UTXO is; the covenant's own spends belong to the tools that build them.

### Cauldron DEX
Fungible token values come from the indexer of Cauldron, the main AMM DEX in the CashTokens ecosystem (`utils/defi/cauldronApi.ts`, one each for mainnet and chipnet, none for testnet4). It runs Riften Labs' indexer (https://gitlab.com/riftenlabs/riftenlabs-indexer), whose source is the reference for its endpoints and answers. The portfolio view always uses Cauldron prices; for the token list and the token send forms they are optional (the `showCauldronFTValue` setting).

### Portfolio Integrations
The portfolio view (`components/portfolio/`) charts the wallet's total value across held assets plus DeFi positions: Cauldron pools, Badgers.cash locks, Emerald DAO keycards, ParyonUSD loans and staking, TapSwap listings, and hodl timelocks. It is valuation only; acting on a position belongs in the dApps. For now every dApp needs its own custom integration: a `utils/defi/` module paired with a row component. How positions are found and valued differs per protocol (electrum contract lookups, data on held NFTs, or OP_RETURN protocol markers read off the wallet's electrum history) and is documented in each module's header comment; why the history is the source, and what each protocol announces: `docs/contract-asset-discovery.md`.

### Wallet Tools
The menu page (the fifth tab, `menuPage`) carries tools that take Cashonize beyond a minimal wallet, from message signing to flipstarter pledging (components in `tools/` and `identities/`, logic in `utils/tools/`). Newer tools track a utxo's lifecycle: a flipstarter pledge reserves its coin and keeps its data keyed by outpoint for as long as the wallet holds the coin, and the identities page reserves an identity's UTXO, or the AuthKey that opens its covenant, re-resolving which outpoint that is on every visit because the coin moves whenever the metadata is updated elsewhere. The identities page also holds back what the user never listed; its detection and following paths are described in `docs/bcmr-identities.md`.

### App Lock
An optional PIN (`stores/appLockStore.ts`) gates the interface: the wallet is not loaded until the first unlock, and `confirmPin()` is asked before a spend (inside `store.spend.*`), a dApp transaction signature and a seed reveal; message signing asks none. It is not encryption, which is a setting of its own (below), and anything that spends past `store.spend` has to ask for the PIN itself. On Android a fingerprint or face can stand in for the PIN (`utils/biometrics.ts`), the system prompt passed being as much a gate as a typed PIN, with the PIN as the fallback.

### Wallet Encryption
An optional password (`stores/encryptionStore.ts`) encrypts the stored seed phrases. It is asked once per start, before the wallet loads; after that the app lock confirms, with the password in place of a PIN that is not set. The PIN never opens the encrypted wallets. Storage format and limits: `docs/indexeddb.md`.

### Component Organization
Single-route SPA — views are switched via `store.displayView` in `WalletPage.vue`. The tabs are one list in `general/mainNav.vue`, drawn under the logo or as a bar at the bottom of a phone screen; the page decides which.

`src/components/` holds the four main tab views (`bchWallet`, `myTokens`, `connectDapp`, `menuPage`), the two pages the wallet tab's actions open (`receivePayment`, `sendPayment`), `hdAddresses`, `faqPage`, `aboutCashonize` and `walletOnboarding` at the root, with a folder per area below: `tools/`, `identities/`, `wallets/`, `settings/`, `walletconnect/`, `cashconnect/`, `wizardconnect/`, `history/`, `portfolio/`, `tokenItems/`, `qr/` and `general/` for what several views reuse. `src/utils/` is grouped the same way (`dapp/`, `defi/`, `wallet/`, ...).

Two components sit outside their folder's protocol: `WC2TransactionRequest` is shared with wizardconnect, and the WizardConnect sign dialogs are opened from `wizardconnectStore` rather than from a session component.

### Validation
Zod schemas in `utils/zodValidation.ts` validate external data (WalletConnect params, API responses, BCMR data). External data is typed `unknown` until validated, and the lint keeps untyped values from flowing into typed code; the app's own localStorage is trusted and read with a cast.

### Quasar Framework
Docs: https://quasar.dev/docs

- **Boot files** (`src/boot/`): Run at app startup - `icons.ts`, `i18n.ts`, `deepLinking.ts`, `biometrics.ts` and `systemBars.ts` (Capacitor only), `plausible.ts` (SPA production only)
- **Plugins**: `Notify` for toasts, `Dialog` for confirmations and custom dialogs (configured in quasar.config.ts)
- **Mode/env detection**: In app code, use Quasar v3 `import.meta.env.QUASAR_*` constants, e.g. `import.meta.env.QUASAR_SPA_MODE`.
- **Capacitor devDependencies**: Capacitor packages are in root `devDependencies` for typechecking only; builds resolve them from `src-capacitor/node_modules`, which web, desktop and CI do not install. Code those builds also load never imports them: Capacitor-only boot files (`deepLinking.ts`, `biometrics.ts`, `systemBars.ts`) do, and hand on what is needed

### Styling
Base CSS from a vendored subset of chota (`src/css/chota-subset.css`), custom styles in `src/css/`. Material icon names are mapped to SVG constants in `src/boot/icons.ts`; Quasar components use the `svg-material-icons` icon set, with no icon webfont.

Component styles are plain CSS by default; a few use `<style scoped lang="scss">` where variables or a mixin avoid repeating a block (sass is available through Quasar).

### Accessibility
Everything clickable is reachable with Tab and pressed with Enter or Space, so it is a native `<button type="button">` (or a link), not an element with a click handler: a `div` with `role="button"` is mouse-only until it is given focus and keys by hand. The `.plain-button` class in `app.css` takes chota's button look off a button that draws itself as a link, pill or tab. A control that shows state says so to screen readers too (`aria-pressed`, `aria-expanded`, `aria-current`). The details and the pitfalls of converting an element: `docs/accessibility.md`.

### Internationalization (i18n)
Uses `vue-i18n`. In Vue components use `useI18n()` composable; in utility files use `i18n.global` from `src/boot/i18n.ts`.
English is bundled as the fallback; every other language is its own chunk, so change the language only through `switchLocale` in `src/boot/i18n.ts`, which loads it first.
Numbers follow the region, not the language: amounts are shown in the user's number format setting (English by default, or the system's locale) and typed with a dot or a comma as the decimal mark and no grouping, the format breaking the tie on `1,000` (`utils/numberFormat.ts`). Machine formats (BIP21, dApp payloads, CSV) always use a dot.

## Testing

Unit tests (`/test`, vitest) and E2E tests (`/test/e2e`, Playwright). IndexedDB-backed code (wallet storage) is unit-testable against `fake-indexeddb`. See `development.md` for full setup details.

## Dependency Pinning

Security-critical dependencies (key material, signing, dApp communication: bch-wallet-lib, libauth, walletkit, @walletconnect/core, cashconnect, wizardconnect) use exact versions in `package.json`; the ones that also appear as transitive deps are pinned graph-wide in the pnpm `overrides` block. Upgrades to these must be deliberate and reviewed — bump both places together.

A pinned dep may carry a pnpm patch, declared with its reason in `pnpm-workspace.yaml` and dropped once the fix lands upstream.

## Code Style Preferences

This is a crypto wallet - a security-sensitive environment where being overly careful is preferred over under-careful.

- **Check related files first**: Look for existing patterns before implementing - avoid duplication or accidentally deviating from established conventions
- **Prefer minimalism**: Choose simple, low-complexity solutions; when unsure about complexity, step back and consider carefully
- **Practical security focus**: Address real security concerns, don't get lost in theoretical edge cases
- **Meaningful tests**: Write tests that actually catch issues, not testing theatre
- **Readable over clever**: Prefer simple variable assignment + conditional override over ternaries for complex logic
- **Never await in argument position**: `f(await g(), x)` hides the I/O behind f's name; assign it first. A leading `(await g()).filter(...)`, `Number(await g())` or `if (await g())` hides nothing and stays as it is
- **Question necessity**: If something seems unnecessary, it probably is - ask before adding
- **Tooltips use `InfoPopup`**: an explanation goes in `general/InfoPopup.vue`, not a `title` attribute, which never opens on touch
- **Comments earn their place**: A comment adds context that is not local to the code, documents a low-level detail or documents a high-level design; it does not repeat the code. Medium-sized comments are fine; no paragraphs or big comment blocks
