# Token metadata

Where a token's name, symbol, icon and decimals come from, and why the decimals are handled unlike
the rest. Read this before adding anything that shows a token amount, or that turns an amount the
user typed into one that is sent, requested or burned.

## Where it comes from

**Token metadata comes from one indexer, trusted as served.** The wallet asks the token metadata
indexer (Paytaca's BCMR indexer by default, user-selectable in the advanced settings) for each
category it shows, and does not resolve or verify the on-chain registries itself, much as it trusts
its electrum server for the chain (see the Electrum Trust Model in `AGENTS.md`). Every reply is
schema-checked and kept only for the category it was asked for: a reply about another token counts
as a failed lookup (`stores/storeUtils.ts`, and `fetchTokenInfo` in `store.ts`). A token's own
published file, checked against the hash on chain, stands in when the lookup failed or no indexer is
configured, and for an identity this wallet controls also when the indexer has none; its decimals
count like the indexer's. The identities page verifies registries as well: `docs/bcmr-identities.md`.
Metadata arrives after the coins it describes, and can fail on its own.

## Why the decimals are different

**The name, symbol and icon are cosmetic; the decimals are not.** A token amount on chain is a whole
number of base units, and the decimals say how a person reads it: with 8 decimals, 500000000 base
units are 5 tokens. With 0 decimals in their place, a user typing "5" sends 5 base units, 0.00000005
of a token, and a payment request asks the payer for the same wrong amount. Nothing on chain catches
it: the transaction is valid, only not what the user meant. So a missing answer is never read as 0
decimals.

## What a lookup can come back with

Each lookup of a category ends in one of three outcomes (`MetadataLookup` in `storeUtils.ts`),
recorded per category in `store.metadataLookups`:

| Outcome | When | What it says about the decimals |
|---|---|---|
| `found` | the indexer answered with the token's metadata | its `decimals`, 0 when the field is absent (the BCMR default) |
| `none` | the indexer's own error reply for the category: its 404 for a category it does not know, or an error about this one | this indexer has no metadata for the token |
| `failed` | no usable answer: unreachable, timed out, a server error, a 404 without a JSON error reply (a mistyped custom URL answering with the host's page), a reply about another category, or one that is not the indexer's at all | nothing |

`none` is one indexer's word, not the chain's: a token it has not indexed yet, or one whose registry
it could not read, is `none` too. The indexer's 404 carries no category, so it is told apart by its
shape alone, a JSON body with an `error`: another service answering that way reads as `none`. A
category looked up through an NFT counts that lookup's answer too, which assumes the indexer answers
an unknown commitment of a known category with the category's metadata, as Paytaca's does. A
network without an indexer (testnet4) has no metadata to find, so its lookups are `none`.

Answers with metadata are cached for up to 7 days (`cachedFetch`); `none`, a failure, and a reply the
wallet rejects are asked again at the next lookup.

A later `failed` lookup never undoes an answer the session already has. A form that needs the
decimals of a token whose lookup failed looks it up again when it opens (`store.retryTokenMetadata`).

## Remembered decimals

**The decimals of every token whose metadata loaded are remembered** (`utils/tokenDecimals.ts`,
localStorage key `tokenDecimals-<network>`), for all wallets on the network: a category is the same
token in every wallet. They cover the cases where a lookup comes back without the metadata it had
before: the indexer is down, the cached answer expired and its refresh failed, or the user switched
to an indexer that does not know the token. Creating a token remembers its decimals too, since no
indexer knows a token that new and its first issue from the reserve is typed in them.

A `found` lookup updates the remembered value, so changed decimals are followed once the indexer is
asked afresh: after the cached answer expires (up to 7 days), or on an indexer change. An indexer
switch keeps them. Only deleting all wallets and data clears them.

The trade-off: a remembered value stands in whenever the session has no metadata, an indexer
answering `none` included, so a token whose decimals changed while the indexer is unavailable reads
with the old ones. Decimals that change
after a token is in use break every wallet's balances, so it is rare, and refusing on every outage
would make tokens unsendable whenever a third-party indexer is down.

## Reading a typed amount

**`store.getTokenDecimals(category)` is the one source for reading a typed amount.** In order:
1. the metadata this session found;
2. the remembered decimals;
3. 0, when the indexer answered `none` and the token was never seen with metadata;
4. otherwise `undefined`: the lookup is still pending, or failed for a token never seen.

**When it is `undefined`, nothing turns a typed amount into base units.** The form says the token's
metadata has not loaded and refuses, and so does `Max`, since it fills the field in the same
decimals. This covers:
- sending a token, from the Send page and from the token's row (`utils/payments/sendFungibleTokens.ts`);
- burning tokens from the token's row;
- the amount of a token payment request on the Receive page;
- issuing from and adding to an identity's reserve;
- the fiat value of a typed amount (`TokenFiatValue.vue`);
- filling a form's amount from a scanned token payment request.

## Showing amounts

**Amounts shown beside a form read in the same decimals as the form.** The token row's balance and
held back part, the Send page's available amount, the token picker, and the identity card's reserve
and confirm dialogs all use `getTokenDecimals`, so with remembered decimals the balance and the amount
typed against it agree.

**Elsewhere display may be wrong while metadata is missing.** History amounts, the CSV export and
the portfolio read the session's metadata, with 0 decimals for as long as the lookup has not found
it. The history holds a token's amount back until its lookup has come back, failed or not. The dApp
sign dialogs, the sweep preview and TapSwap listings look up tokens into their own state, for
display only, and neither record nor remember them.

## Adding a token form

- Read the decimals from `store.getTokenDecimals(category)`, never from `bcmrRegistries` and never
  with `?? 0`; show the amounts beside the form with the same decimals.
- On `undefined`: show `tokenItem.errors.decimalsUnknown`, leave `Max` and any prefill empty, refuse
  on submit, and call `store.retryTokenMetadata(category)` when the form opens.
- Look the category up yourself if the wallet may not hold it (`store.fetchTokenMetadata`):
  `retryTokenMetadata` only repeats a lookup that failed, and a category nothing asked about stays
  `undefined`.
- Amounts already in base units need no decimals: a payment request's `f=`, a dApp's transaction, and
  the sends that move whole coins (transfer all, sweeps). Token creation is the one form that reads
  an amount in decimals the user chose.
