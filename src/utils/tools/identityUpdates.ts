// Update notices for identities held elsewhere. State is compared with state, at no cost beyond the
// resolve that runs anyway, so a change undone between two looks is not seen; the history has it.

import type { IdentityState } from "src/utils/tools/authchainIdentity";

// A burn ends the identity, so it comes with the transfers
export type IdentityUpdateType = 'transfer' | 'reserve' | 'metadata';
// most told first: a metadata update is what a holder sees, a transfer the rarest
export const identityUpdateTypes: IdentityUpdateType[] = ['metadata', 'reserve', 'transfer'];

export interface IdentityBaseline {
  authhead: string;
  lock?: string; // the identity output's locking bytecode: who holds it
  reserve: string; // its own category's fungible amount on the identity output, as a decimal string
  nft?: string; // the capability of its own category's NFT riding on the identity output
  publication?: string; // the hash of the last publication on the chain
  seenAt: number; // when this was recorded, against when the notices were turned on
}

export interface IdentityUpdate {
  kind: 'transfer' | 'burned' | 'reserve' | 'nft' | 'metadata';
  detectedAt: number;
  from?: string; // before: the reserve, the NFT capability, or the publication hash
  to?: string;
  publishedAt?: number; // when the new publication was mined, for metadata
}

const typeOfKind: Record<IdentityUpdate['kind'], IdentityUpdateType> = {
  transfer: 'transfer',
  burned: 'transfer',
  reserve: 'reserve',
  nft: 'reserve',
  metadata: 'metadata',
};
export function updateTypeOf(update: IdentityUpdate): IdentityUpdateType {
  return typeOfKind[update.kind];
}

// Only an identity held elsewhere has updates to tell: a held one changes by this wallet's hand
export function baselineOf(identity: IdentityState, now: number): IdentityBaseline | undefined {
  if (identity.status !== 'notHeld' && identity.status !== 'burned') return undefined;
  if (!identity.authheadTxid) return undefined;
  const token = identity.identityOutput?.token;
  const ownToken = token?.category === identity.category ? token : undefined;
  return {
    authhead: identity.authheadTxid,
    ...(identity.identityOutput ? { lock: identity.identityOutput.lockingBytecode } : {}),
    reserve: (ownToken?.amount ?? 0n).toString(),
    ...(ownToken?.nft ? { nft: ownToken.nft.capability } : {}),
    ...(identity.publication ? { publication: identity.publication.hash } : {}),
    seenAt: now,
  };
}

export function updatesBetween(
  before: IdentityBaseline,
  after: IdentityBaseline,
  identity: IdentityState,
  now: number,
): IdentityUpdate[] {
  if (before.authhead === after.authhead) return [];
  const updates: IdentityUpdate[] = [];
  if (after.publication && before.publication !== after.publication) {
    const publishedAt = identity.publication?.timestamp;
    updates.push({
      kind: 'metadata', detectedAt: now, to: after.publication,
      ...(before.publication ? { from: before.publication } : {}),
      ...(publishedAt !== undefined ? { publishedAt } : {}),
    });
  }
  if (before.reserve !== after.reserve) {
    updates.push({ kind: 'reserve', detectedAt: now, from: before.reserve, to: after.reserve });
  }
  if (before.nft !== after.nft) {
    // no NFT at all is '', apart from an immutable one, whose capability is 'none'
    updates.push({ kind: 'nft', detectedAt: now, from: before.nft ?? '', to: after.nft ?? '' });
  }
  // A move that also published or changed the reserve or its NFT is its holder's own operation,
  // which an HD wallet sends to a fresh address of its own; a move alone is what a transfer is
  if (identity.status === 'burned' && before.lock !== after.lock) {
    updates.push({ kind: 'burned', detectedAt: now });
  } else if (before.lock !== after.lock && !updates.length) {
    updates.push({ kind: 'transfer', detectedAt: now });
  }
  return updates;
}
