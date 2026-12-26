# BCMR Identities in Cashonize

How the wallet models, finds, protects and updates authchain identities, and which of it
is the standard and which is the wallet's own rule. Read this before touching the
identities page, the create page, the identities store or the reservation code. The
standard is [CHIP-BCMR](https://github.com/bitjson/chip-bcmr); the covenant is the
[AuthGuard standard](https://github.com/mr-zwets/AuthGuard)'s, which
[CashTokens Studio](https://cashtokens.studio) implements.

## The model, in the spec's words

- **Authbase.** A transaction. Any transaction can be one; its hash is the identity's
  permanent id and root of trust.
- **Authchain.** The lineage of output 0: the authbase, then the transaction that spent its
  output 0, then the one that spent that transaction's output 0, and so on.
- **Authhead.** The latest transaction in the chain, the one whose output 0 is unspent.
- **Identity output.** That unspent output 0. The wallet calls it the identity's UTXO.
  Whoever holds it holds the identity: spending it to a new address is transfer and key
  rotation in one, and spending it in any other way is what the wallet exists to prevent.
- **Publication.** An output on an authchain transaction, `OP_RETURN "BCMR" <hash> <uri>...`,
  committing to the hash of a registry file hosted off chain and saying where it is
  hosted. A bare domain means the well-known path
  `/.well-known/bitcoin-cash-metadata-registry.json`.
- **Registry.** The hosted JSON file. Its `identities` are keyed by authbase, each a
  history of snapshots by timestamp; the current snapshot is the latest one not after now.

For a token, the authbase is the transaction whose output 0 the genesis spent, so the
token's category is the identity's authbase. That is a consensus fact, not a convention.
The spec's identities are not only tokens: people, organizations and contract systems
are identities too, differing only in having no token on their chain.

## Three rules the wallet holds to

**Forward only.** Resolution goes authbase to authhead: one Chaingraph query, or over
electrum one link at a time when no instance is configured or it does not answer, each
identity output asked whether it is unspent and, if not, its address's history read for the
transaction that spent it. That walk is a few round trips per link, so it stops at ten links
and reports a longer chain as unresolved rather than at a link that is not its head; a chain
through an address busier than the server's history limit, an exchange's, is unresolved too,
since the server answers with no history for it. It stands in for the listed
identities, keys, inspects and a card's history, and for the followed tokens only where no
instance is configured: an instance that is down is reported as an outage rather than
walked around, a hundred chains at every open until it is back. The other direction has no
answer: every transaction is an authbase, so a coin at output 0 sits on
one chain per ancestor and "its" authbase is undefined. The wallet never derives an
authbase from a coin. A coin gets a name from one of three sources only: a token on its
chain (the category names the chain), a registry reached through a publication on its
chain (verified by hash, then each named authbase resolved forward to see whose chain
ends at this coin), or the user pasting the authbase. A coin held back without a name is
the honest state until one of those applies.

**Verified, not trusted.** Chaingraph and electrum are unverified servers, as everywhere
in the wallet. Registry hosting is untrusted by design: the on-chain hash is what
authenticates a file, so every registry the wallet acts on is fetched fresh and hashed
against the chain, and what a publisher is shown before signing comes from that file
parsed, never cast. A name from a registry is accepted only when the hash matches the
publication on this coin's chain and the forward resolution of that authbase ends at this
coin. What a guarded identity's output carries is Chaingraph's claim, since the coin is
not here, and the key an adopted guard is named with comes from the indexer's copy of the
registry; both can only make the wallet compare against a covenant the chain then has to
match, so the worst either can do is hold a coin back.

**Reserve first, tell every time.** An identity output the wallet holds is
held back from coin selection the moment the wallet knows, without asking: a question can be
answered wrong or too late, and the spend it prevents is final. An AuthKey is told but not held
back: it is an NFT, which a BCH send never picks and a token send only when it is the one being
sent, so a hold would protect it from nothing but its owner's own choice, and would leave it
behind when a wallet is emptied. The reservation is local and
advisory: another app on the same seed spends the coin regardless, which the copy says
wherever the fact matters. Its effects are visible: the coin leaves the spendable pool,
its BCH leaves the balance, a reserve on it shows in the token list as held back, and a dapp transaction
spending it is refused at signing: outright for an identity UTXO, unless the user option
lets connected apps spend them, and then only when output 0 provably returns to this
wallet, with the approval dialog naming the identity and what its output carries before
and after; a key is signed only when the same NFT comes back, since the covenant needs it as an
input. That check reads the wallet's own stored list of its AuthKeys, so it holds before the open's
resolve has answered and through an outage. CashConnect has no such check, so the keys are left
out of the coins it is given. The only releases are the identity's own transfer and Remove on the identities page,
and the one the wallet makes itself for a contract's chain, under Spec versus convention.
Remove waits for the identity to resolve, since only a resolved state names the coin to
release, unless it was watched at the last complete resolve and so holds no coin here; one that
never resolves stays listed. The AuthKeys earlier versions held back are released by the first
resolve that finds what they open.

## What the wallet does and does not do

Does: create (a token genesis, or any UTXO at output 0 for an identity that is not a
token), hold identity outputs back, resolve where each listed identity is held,
fetch and hash what the published locations serve, build the publication, reserve and
transfer transactions (all one shape: the old identity output in, the new one at output 0,
the publication output beside it when there is one), mint from an identity UTXO as the
authchain operation it is, and read the chain as the identity's history.

Does not: author or host registries (the generator and the user's hosting do that), build
covenant spends (Studio does), or let a dapp move an identity out of the wallet.

## How an identity gets onto the page

- **Made here.** The create page lists a genesis and reserves its output 0 before any
  indexer has seen it; the identities page's Create new identity tab, behind a user option,
  does the same for a picked UTXO.
- **Found in the wallet's own history.** The wallet's transactions are read for two markers,
  through the index that keeps them between opens (`utils/history/transactionIndex.ts`, see
  `transaction-history.md` and `contract-asset-discovery.md`): a genesis these keys made, and
  a publication these keys made. Each marker fires on the link that carries it, which is
  rarely the chain's last: a mint, a transfer or a move into the reserve continues the chain
  at output 0 and publishes nothing. So each is followed forward along the output-0 spends the history holds, which
  is the authchain itself, and it is the link that walk ends at that is matched against the
  wallet's coins. A marker is what triggers any of this, but the walk then follows every
  output-0 spend, since a link is told from an ordinary transaction only by its inputs: splitting
  the tokens off an identity, or emptying its reserve, leaves the chain continuing on a
  plain BCH output that nothing marks. A chain that leaves this history is followed as far
  as it reaches, and a wallet with no marker keeps nothing. The walk also ends at the first
  link whose output 0 is neither key-held (P2PKH) nor an AuthGuard, which is narrower than the
  spec; why is under Spec versus convention. A
  publication names its chain by the token on the identity output; when that output carries
  none, an identity received by transfer say, or one that is not a token's, the chain is
  named from the registry the publication commits to: the file is fetched from the first
  location serving the bytes the chain's hash names, the authbases it lists are resolved
  forward, and the one whose chain ends at a coin this wallet holds is the identity, which
  need not be the publication's own output, since the identity may have moved to another own
  address since. The file is trusted for nothing, since the hash proves the bytes and the
  resolve proves the match. This is the one hosting fetch the open pass makes, every other
  waits for a page visit, and it is allowed because only a publication this wallet made is
  fetched for, so the host reached is one the user chose when publishing, or the configured
  IPFS gateway; each publication is tried once per wallet load, twenty authbases at most. A chain
  that never published, or whose file no location serves, is listed by the user adding its
  authbase.
- **Followed as a held token's identity.** The identity of every token the wallet holds is
  followed passively, in batches of forward lookups: the first hundred held categories at
  open, every one of them on the page's visit, less what a lookup answered since the visit
  began. Not listed, not reserved, never news, until its identity output turns out to be
  here, when it is promoted to the list, held back and announced. A setting turns the
  following on; it is off by default, and the developer option that resolved authchains
  before this page existed carries over, since the people who used it are the ones the
  following serves.
- **Added by id.** Any authbase, a token's or not, an identity kept in a guard included.
  The confirm says where the identity is held before listing it: here, and held back, or
  in a covenant this wallet has the key to, or elsewhere, and only watched.
- **Held through a key.** A guarded identity is recognised in the resolve that finds its
  output, by the covenant's bytecode, through the key the wallet holds for it. The
  following is what brings one onto the list, and with the setting off it still asks about
  the categories of held NFTs shaped like a Studio key, so a key handed to this wallet is
  recognised whatever the setting says. Asking about a key's category resolves the key's
  own chain, which ends at the identity's authhead: the token on that output is the
  identity, and it is that category, named and with its own metadata, that gets listed and
  resolved in a second pass. A list still naming a key's category, which is what the wallet
  wrote before it read the chain this way, is corrected to the guarded identity by the same
  rule on the next resolve, and pasting a key's category into Add existing lists the
  identity it guards. One AuthKey can guard several identities, and this path finds only the
  one whose genesis merged with the key's: an identity that adopted the same key later has no
  link to it that a forward resolve of the key's chain reaches, so it arrives through the
  following or by its id like any other. Once listed, the card and the token list both count
  every identity the key opens, since that is read off the resolved states rather than off
  the key's chain.

The page has two tabs, the identities this wallet follows and the ones it controls. It opens on
the followed, where a token holder's are, and only on the controlled when it has just found
some; it never moves the user afterwards. Watched identities reserve nothing and are on the
follow tab; the followed token identities are a collapsed group below them. Whenever the wallet
lists something the user did not ask it to, a coin found in its history, a key, a
promotion, it says so in a dialog naming the token and what the wallet holds of it. That happens at
open and on the page's visit, and for a Studio key also as it arrives, so the dialog follows the
creation it is about; a Chaingraph instance that has yet to see the genesis is asked again a few
times over the next minute or so. A watched
identity whose authhead arrives is told as an arrival, across restarts: the resolve keeps which
listed identities were held elsewhere last time.

**Update notices** for the identities held elsewhere are off until the user picks a kind on the
follow tab: metadata updates, reserved supply, transfers (a burn among them); the followed
token identities count too while following is on, from when it was last turned on. Each resolve
that runs anyway, at open and on the page's visit, compares an identity's authhead state with
how it was last seen: who holds the identity output, the reserve and the NFT on it, the last
publication's hash. A move alone is a transfer; one that comes with a publication, a reserve or
an NFT change is most often the holder's own operation, which an HD wallet sends to a fresh
address, but a takeover looks the same, so it is told beside that change. With the notices on,
the open checks every held token rather than the first hundred. An identity held here in
between starts over, so this wallet's own operations are not told as news. What changed is
marked on the card, counted on the tab and the menu row, until marked seen; nothing else is
sent anywhere, and the hosting is not reached. It compares states rather than walking the links
between them, so something done and undone between two looks is not seen; the identity's
history has every link. A first sighting, and one made before the notices were last turned on,
only record (`utils/tools/identityUpdates.ts`).

## Spec versus convention

- **The last publication on the chain.** The spec's resolution reads the publication off
  the authhead transaction's outputs and says nothing about earlier links. The wallet, like
  the token metadata indexer, takes the last publication anywhere on the chain: transfers
  and reserve moves carry none, and those are the operations this wallet makes, so the
  strict reading would leave an identity without a registry after each of them. See the
  future item on carrying the pointer forward.
- **History detection ends where the chain enters a contract.** By the spec, whoever holds
  the identity output holds the identity, however it got there. Detection from the history
  asks more: it follows a chain only while output 0 is key-held (P2PKH) or an AuthGuard.
  - *Why.* Contract systems built on token geneses. A dapp can have the user sign a genesis
    that spends the user's own output 0 and mints straight into a covenant, a per-user ticket
    or position whose NFT is the contract's state. The contract spends it at input 0 as it
    settles, and a settlement paying this user at output 0 continues the chain onto an
    ordinary coin of theirs. Read by the spec, that coin is the authhead of a token the user's
    keys created, which is literally true, so the wallet held it back and announced an
    identity the user never knew of, together with whatever the coin carried: a payout. A
    prediction market surfaced this at scale (BCH Guru over CashConnect: one genesis per bet,
    winnings paid at output 0, so every win was held back). A P2PKH wallet cannot read a
    contract's intent, so it cannot tell a contract's state from an identity parked in one;
    between key-held addresses there is no such doubt.
  - *How.* The rule reads the locking bytecode rather than the address, since a P2S contract,
    standard since the 2026 upgrade, has no address form at all (bch-wallet-lib reports the
    bytecode of every history input and output). An AuthGuard is
    told from the link that spends it: the covenant requires its AuthKey at input 1, so an
    input 1 whose category derives that very output's bytecode proves it, from the history
    alone and the same way the resolve recognises a guard. That keeps the identity's way into
    CashTokens Studio and back out to this wallet, both of which the create page promises,
    and a Studio genesis, which this wallet signs and which mints straight into the guard.
  - *What it gives up.* An identity this wallet made that went through any other contract and
    came back, a multisig say, is no longer found in the history. It still arrives the ways
    that resolve by the spec: the following, its id, or as a watched identity's arrival.
  - *Alternatives considered.* Ending the walk wherever output 0 leaves this wallet's own
    lockings is simpler, but loses the ordinary round trip between a person's own wallets.
    Ending it only where output 0 enters a contract carrying a minting NFT guesses at the
    contract's design and misses the next pattern (a mutable NFT, fungible state, plain BCH at
    output 0). Revisiting this needs a signal that a link coming back out of a contract was the
    user's own doing; one of this wallet's inputs in that link is not one, since a settlement
    can spend a user's coin too.
  - *Cleaning up after v0.14.1.* Wallets that ran the walk before this rule have such payouts
    listed and held back, so the open pass removes a held identity, as Remove does, when its
    genesis is in this history, the contract output the walk now stops at carries the
    category's own NFT and the history holds the link past it, and the wallet never received
    any of its tokens. Keyed on that shape, whatever the payout carries, BCH or a token; the
    NFT is a condition of this one-off cleanup only, not of the walk. It runs once per wallet
    per network, after a resolve that answered for every identity, so an identity the user
    adds back by hand stays.
- **AuthGuard and AuthKey** are the AuthGuard standard's, which CashTokens Studio
  implements: a covenant holding the identity output, opened by an NFT. The covenant's
  script follows from the key's category, so a guarded identity is recognised the way the
  standard verifies one, by deriving the covenant's locking bytecode and comparing it with
  the identity output's; the resolve already carries that output. **The key's category is
  its own.** The standard's genesis spends two authbases in one transaction, the identity's
  at input 0 and the key's at input 1, so the two chains merge there and share every link
  after, and neither category can be read off the other. Three things name a candidate key,
  and the derivation decides between them: the identity's own category, for a chain guarded
  by a key minted in it; the one the registry names in `extensions.authNft`, read off the
  indexer's copy, for an identity that adopted a guard later; and every key this wallet
  holds, since a covenant derived from one of those that matches is one this wallet can
  open. The third is what recognises the ordinary Studio identity, whose key nothing on the
  chain names. That third source runs over every held NFT with no amount and no capability, so
  any such category derives a candidate covenant: two hashes each, and a match is
  self-proving, since spending the output means presenting that very redeem script. What it
  does not do is make a collectible into a key. A griefer can still send a commitment-`00` NFT
  of a category the wallet follows and have it read as key-shaped, which costs a resolve and
  nothing else: the NFT stays an ordinary transferable NFT unless a real covenant matches, and
  where one does the wallet holding the NFT back is the right answer, which is the worst either
  source can do.
  A key is any NFT of that category with no amount and no capability; that much
  is the standard's. Studio mints its keys with commitment `00`, which the covenant never
  reads, so that is a convention, and the one thing that tells a Studio key from a
  collectible before its identity is resolved: the wallet uses it to decide which held
  categories to look up at open when following is off. The wallet
  does not hold a key back; the covenant's own spends belong to the tools that build them.
- **A restricted gateway is not a failed publication.** Studio writes two locations into every
  publication it makes, the `ipfs://` URI and the same CID on `ipfs.paytaca.com`, and that
  gateway answers everyone but Paytaca's own apps with an authorization error. The check names
  that case rather than calling the location unreachable, and does not count it towards the
  publication's status: it can never verify, and the file is not what is wrong. The list of
  such hosts is one entry today (`registryFile.ts`) and grows the day another app does the
  same. Only a location's own host counts, since an `ipfs://` location is fetched through
  whichever gateway the user configured, which is a setting rather than something the
  publisher chose.
- **The token metadata indexer** indexes token identities only, keyed by category. That is
  why the identities page resolves and verifies registries itself, and why a non-token
  identity's card shows no name yet: that would come from its registry, which nothing reads
  for display today (see the future items). What it is for is under The indexer's API over
  fetching registries in full. How the wallet uses its answers, and why a typed amount is only
  read with known decimals: `docs/token-metadata.md`.
- **Two indexers, not cross-checked.** What a card shows of an identity, its name, symbol,
  decimals and icon, comes from the token metadata indexer, which follows the authchain and
  fetches the registry by itself; where the chain is and what it last published comes from
  Chaingraph, and the publication pill from the wallet's own fetch of the published file. The
  two can disagree: the indexer lagging behind a new publication, picking a different one, or
  holding a file that no longer matches. Nothing compares them today, so a card can show the
  indexer's name above a publication marked "metadata in sync" whose file says otherwise; the
  pill speaks for the hosted file against the chain, not for what the card shows. The
  indexer's answer does not say which publication it indexed, so lag and a different file
  cannot be told apart from it.
- **The reserve** is the BCMR spec's reserved supply: the fungible supply held on the
  identity output, which moves with the identity and is issued from the identities page.
  The CashTokens CHIP defines reserved supply by capability instead, and the two
  definitions have not been reconciled; that is tracked upstream in
  [chip-bcmr issue #19](https://github.com/bitjson/chip-bcmr/issues/19).

## The indexer's API over fetching registries in full

A registry is one file, and a collection's describes every NFT in it: several on mainnet run
to about 2 to 10 MB. The token metadata indexer answers per category and per NFT commitment,
so a wallet holding one NFT of a collection fetches a few KB for its name and icon, where the
file itself would be all of it downloaded and parsed. A publication's hash verifies only the
whole file, so verifying cannot be done in parts either. A fungible token's registry is a few
KB, and fetching and verifying it is cheap.

The file does stand in where the indexer gives nothing, in two cases. An identity this wallet
controls is read from its publication whenever the indexer has no metadata for it, `none` as much
as a failure: the indexer can be hours of blocks behind a token its creator is looking at, and the
publication is already at hand from the resolve. Every other held token is only when the lookup
failed or no indexer is configured, at most a hundred per pass and a few files at a time: a token
the indexer answers it has nothing for most often has no metadata at all, and each would cost a
chain lookup at every open. The file is hashed against the chain and read for the name, symbol,
icon and decimals, never for the NFT types. An indexer that answers with an older publication is
not second-guessed.

So anything the wallet reads from a registry file of its own, rather than the indexer's
answer, is bounded by this: the page's publication check, which downloads what every
location serves to hash it, the metadata read from the chain rather than the indexer, and
saying what a metadata update changed (see the future items).

## Electrum has no spender lookup

What makes the electrum walk expensive is one missing primitive: the electrum protocol,
and Fulcrum with it, cannot say which transaction spent a given output. The walk has to read
an address's whole history from the link's height on and scan it for the spender, which is
what costs a history call plus raw fetches per link, breaks on an address over the server's
history limit, and is the reason for the cap. A `spent_by` field in Fulcrum's answers has
been requested from its maintainer. Rostrum, the Rust electrum server, already indexes it:
`blockchain.utxo.get` returns an outpoint's status and, when spent, the spending
transaction, its input index and height
([Rostrum protocol methods](https://nexa.gitlab.io/rostrum/protocol/methods/)). Against a
server with that method the walk is one request per link and no history at all, the
history limit stops mattering, and the cap could go; the walk in `electrumAuthchain.ts` is
the place to use it once a configurable server offers it.

## Where the code is

- `src/stores/identitiesStore.ts`: the lists, the resolves, the reservations, the finds
  and the following.
- `src/utils/tools/authchainIdentity.ts`: the publication format, the operations' outputs,
  the resolve, the chain's history.
- `src/utils/tools/registryFile.ts`: fetching, hashing and reading the hosted registry file.
- `src/utils/tools/identityLists.ts`: the persisted lists, and the update notices' maps.
- `src/utils/tools/identityUpdates.ts`: an identity's state as last seen, and what changed since.
- `src/queryChainGraph.ts`: the authhead and history queries.
- `src/utils/tools/electrumAuthchain.ts`: the same answers walked over electrum, the fallback.
- `src/utils/tools/identityDetection.ts`: the two markers read off the wallet's transactions.
- `src/utils/tools/authGuard.ts`: the covenant's script, and what a key is.
- `src/utils/tools/tokenCreation.ts`: the genesis amounts and the coins a genesis can spend.
- `src/utils/wallet/reservedUtxos.ts`, `src/utils/dapp/reservedInputs.ts`: what a
  reservation is, and how a dapp transaction is judged against it.
- `src/components/identities/identitiesPage.vue`, `identityCard.vue`, `identityHistory.vue`,
  `identityActions.ts`, `publicationLocations.vue`, `createTokens.vue`,
  `tokenCreationChoice.vue`, `tokenCreated.vue`, `genesisInputPicker.vue`,
  `src/components/general/identitiesFoundDialog.vue`.

## Future items

What the standard enables that the wallet does not do yet:

- **Identity operations built by dapps.** The standard's point is that identity operations
  are ordinary transactions anyone can build, and a wallet that signs only its own closes
  that off. This release errs on the side of safety: a dapp may spend an identity UTXO only
  with the user option on, and never to move the identity out of the wallet, which is
  restrictive for an identity-management dapp. Only CashTokens Studio exists today and it
  works through the key, which is signed regardless. Loosening this, per dapp or per
  request, is a question for when such a dapp exists.
- **Carrying the metadata pointer forward.** Every operation the wallet builds, a transfer,
  an issue, a reserve move, a mint, leaves the new authhead without a publication output,
  so a resolver that reads only the authhead, as the spec's text says to, finds no registry
  after one. Nothing that exists today reads that way; the wallet and the indexer both walk
  back to the last publication. Two ways to close the gap if it ever matters: re-emit the
  current publication output on every operation, one more output of 40 to 110 bytes each
  time, or have the spec say that the last publication on the chain is the current one,
  which is what every implementation already does.
- **Token metadata from the authchain, without the indexer.** The wallet can follow every held
  token's authchain and read the last publication on it; fetching that registry and hashing it
  against the chain gives a held token's name, symbol, decimals and icon verified rather than
  served. For a fungible token's registry, a few KB, that makes the token metadata indexer an
  optional trusted dependency, a cache in front of what the wallet can check, and removes the
  indexer's limit to token identities. A collection's registry stays the indexer's, since
  verifying it means downloading all of it (see The indexer's API over fetching registries in
  full). The following is off by default for now, because resolving the held tokens' chains
  costs the instance a Chaingraph request per 25 categories at every wallet open, up to four
  in a row for the hundred an open asks, each a few seconds of the instance's time, and what
  it buys today is noticing an identity never listed here whose UTXO reaches this wallet; a
  key that reaches it is recognised by its shape whatever the setting says. It is a realistic
  goal over time: a registry cached by the hash the chain committed to is fetched once per
  publication, not per open, so what remains is the resolve, which is what noticing a change
  costs.
- **What a metadata update changed.** The spec asks clients to surface a change to a held
  token's name, symbol, decimals or icon. The update notices say a new publication was made
  and when; saying what it changed needs the four shown fields persisted per category beside
  the publication hash, read from the verified file, or from the indexer for a collection's
  registry, which runs to megabytes and is verified only whole (see The indexer's API over
  fetching registries in full), said as such. The hosting is reached only on the page's visit,
  as for every other fetch.
- **Cross-checking the indexer.** For a listed identity the page's publication check
  downloads what every location serves already, hashes it and keeps only a status. Keeping
  the verified file and comparing its current snapshot's name, symbol, decimals and icon
  with the indexer's answer, saying so on the card when they differ, costs parsing but no
  request.
- **Readers for identities that are not tokens.** The wallet makes, holds, watches and
  publishes for the spec's dapp, contract-system and organization identities already;
  nothing reads them yet.
- **Pay-to-domain.** The spec's DNS-resolved registries let a domain in the send field
  resolve to an identity through its well-known registry, the domain as the trust root.
  [CHIP-PayPro](https://github.com/bitjson/chip-paypro) is the invoice layer that composes
  with it: BCMR says who, PayPro says what to pay.
- **A registry naming several identities held here.** Naming from a publication's file
  takes the first authbase whose chain ends at a held coin, one per file. A registry that
  names an organization and its dapp, both held by this wallet with bare outputs, names one
  of them and the other waits for the user's authbase; and the announcement reads the match
  as the publication's own chain, which for a sibling named in the same file it is not.
  Listing every held one the file names, and preferring the chain the publication sits on,
  are small; nothing written by Studio or the generator names more than one today.
- **The current snapshot.** The spec's current snapshot is the latest one not after now; the
  wallet's own previews and diffs take the last sorted timestamp, so a registry with a
  future-dated snapshot, the pre-announced migration, would show it early.
