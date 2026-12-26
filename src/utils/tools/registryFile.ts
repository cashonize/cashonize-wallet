// The hosted registry file a publication points at: where it is fetched from, how it is hashed
// against the chain, and what the wallet reads out of it to show a publisher. Nothing here
// touches the chain; the publication output that carries the hash is authchainIdentity's.

import { binToHex, binToUtf8, sha256 } from "@bitauth/libauth";
import { MetadataRegistrySchema, PublishedTokenMetadataSchema } from "src/utils/zodValidation";
import type { BcmrTokenMetadata } from "src/interfaces/interfaces";
import { gatewayUrl } from "src/utils/utils";
import { i18n } from 'src/boot/i18n';
const { t } = i18n.global;

// Where a registry is written: the BCMR generator, an in-house tool whose advanced mode covers the
// identities that are not tokens; the schema and the example registries are for one written by
// hand. The docs are the standard rendered for reading, rather than the markdown.
export const BCMR_GENERATOR_URL = "https://bcmr-generator.app/";
export const BCMR_SCHEMA_URL = "https://github.com/bitjson/chip-bcmr/blob/master/bcmr-v2.schema.json";
export const BCMR_EXAMPLES_URL = "https://cashtokens.org/docs/bcmr/examples";
export const BCMR_DOCS_URL = "https://cashtokens.org/docs/category/metadata-registries-chip";

// What a fetch of one published location found. 'changed' means the location answered with
// something other than what the on-chain hash commits to: for an HTTPS location that is the
// hosted file having been edited since publication, and for an IPFS CID, which cannot serve
// different content, that its content never matched the hash it was published with.
// 'restricted' is a location on a gateway that serves nobody but its own apps, which is a fact
// about that gateway rather than about the hosting or the file.
export type PublicationUriStatus = 'verified' | 'changed' | 'unreachable' | 'restricted';

// Gateways that answer everyone but their own apps with an authorization error, so the file is
// not what is wrong. CashTokens Studio writes this one into every publication it makes.
const restrictedGateways = ["ipfs.paytaca.com"];

// Only a location's own host counts: an ipfs:// location is fetched through whichever gateway the
// user configured, so what that one answers is a setting rather than something the publisher chose.
function isRestrictedLocation(uri: string): boolean {
  if (uri.startsWith("ipfs://")) return false;
  const host = uri.replace(/^https:\/\//, "").split("/")[0];
  return restrictedGateways.includes(host ?? "");
}

// a publication location that hangs must not hang the page; the same bound the Chaingraph requests have
const REGISTRY_FETCH_TIMEOUT_MS = 10_000;
// per spec, a bare domain names the registry at this well-known path
const WELL_KNOWN_REGISTRY_PATH = "/.well-known/bitcoin-cash-metadata-registry.json";

// The form a location is published in: the spec's example drops the https:// and the well-known
// path, since a reader assumes both. Anything else, the root's trailing slash included, is kept.
export function publishedFormOf(uri: string): string {
  if (uri.startsWith("ipfs://")) return uri;
  const location = uri.replace(/^https:\/\//, "");
  if (location.endsWith(WELL_KNOWN_REGISTRY_PATH)) return location.slice(0, -WELL_KNOWN_REGISTRY_PATH.length);
  return location;
}

// A scheme in front of a location, "http://" say: a letter, then letters, digits or + . - up to "://"
const URI_SCHEME_REGEX = /^[a-z][a-z0-9+.-]*:\/\//i;

// What the spec lets a registry be served from: HTTPS, which a location without a scheme is
// assumed to be, or IPFS. Any other scheme is refused before it is read or published.
export function isSupportedLocation(uri: string): boolean {
  if (uri.startsWith("https://") || uri.startsWith("ipfs://")) return true;
  return !URI_SCHEME_REGEX.test(uri);
}

// Where a published location is actually fetched from: publishedFormOf read back, an https://
// prefix stripped in case a publisher kept it, and a bare domain naming the well-known path.
export function registryUrlOf(uri: string, ipfsGateway: string): string {
  if (uri.startsWith("ipfs://")) return gatewayUrl(uri, ipfsGateway);
  // Per spec a bare domain means the well-known file on it, while anything naming a path is taken
  // as published. A trailing slash is such a path, the root itself, so the two forms differ.
  const location = uri.replace(/^https:\/\//, "");
  const namesAPath = location.includes("/");
  return `https://${location}${namesAPath ? "" : WELL_KNOWN_REGISTRY_PATH}`;
}

// The hash the wallet publishes for a registry file, and so also the one it verifies against:
// sha256 over the file's bytes exactly as served.
export function registryContentHash(content: Uint8Array): string {
  return binToHex(sha256.hash(content));
}

// Always a fresh fetch, never the metadata cache: every caller here is asking what a location
// serves right now, which a cached copy cannot answer. Undefined when it does not answer at all.
// The bytes as served, since that is what the hash covers: decoding to text first would drop a
// byte order mark and mend invalid sequences, and hash a file nothing else would recognise.
async function fetchRegistryBytes(uri: string, ipfsGateway: string): Promise<Uint8Array | undefined> {
  try {
    const response = await fetch(registryUrlOf(uri, ipfsGateway), {
      cache: "no-store",
      signal: AbortSignal.timeout(REGISTRY_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    return new Uint8Array(await response.arrayBuffer());
  } catch {
    return undefined;
  }
}

async function fetchRegistryText(uri: string, ipfsGateway: string): Promise<string | undefined> {
  const served = await fetchRegistryBytes(uri, ipfsGateway);
  return served === undefined ? undefined : binToUtf8(served);
}

// The registry as currently published, for saying what an update changes. The first location that
// answers is enough: the hash check that has to hold happens against the candidate, not this.
export async function fetchPublishedRegistry(
  uris: string[],
  ipfsGateway: string,
): Promise<string | undefined> {
  for (const uri of uris) {
    const content = await fetchRegistryText(uri, ipfsGateway);
    // a location that does not answer is not the one to read the current file from
    if (content !== undefined) return content;
  }
  return undefined;
}

export async function checkPublicationUri(
  uri: string,
  expectedHash: string,
  ipfsGateway: string,
): Promise<PublicationUriStatus> {
  const served = await fetchRegistryBytes(uri, ipfsGateway);
  if (served === undefined) return isRestrictedLocation(uri) ? 'restricted' : 'unreachable';
  return registryContentHash(served) === expectedHash ? 'verified' : 'changed';
}

// One registry, however many mirrors: every location has to serve byte-identical content, so the
// hash published commits to all of them at once. Fetched fresh, like the badge checks.
export interface CandidateRegistry {
  hash: string;
  content: string;
}

export async function fetchCandidateRegistry(
  uris: string[],
  ipfsGateway: string,
): Promise<CandidateRegistry> {
  if (!uris.length) throw new Error(t('identities.publish.errors.noUris'));
  const unsupported = uris.find(uri => !isSupportedLocation(uri));
  if (unsupported) throw new Error(t('identities.publish.errors.unsupportedLocation', { uri: unsupported }));
  const fetched = await Promise.all(uris.map(async uri => {
    const served = await fetchRegistryBytes(uri, ipfsGateway);
    if (served === undefined) throw new Error(t('identities.publish.errors.unreachable', { uri }));
    return { uri, content: binToUtf8(served), hash: registryContentHash(served) };
  }));
  const first = fetched[0]!;
  const mismatch = fetched.find(entry => entry.hash !== first.hash);
  if (mismatch) throw new Error(t('identities.publish.errors.mirrorMismatch', { uri: mismatch.uri }));
  return { hash: first.hash, content: first.content };
}

// The registry a publication commits to, from the first location serving the bytes the chain's
// hash names; a location serving anything else is passed over, since the hash is the whole of
// the trust. Undefined when no location serves it.
export async function fetchVerifiedRegistry(
  uris: string[],
  hash: string,
  ipfsGateway: string,
): Promise<string | undefined> {
  for (const uri of uris) {
    const served = await fetchRegistryBytes(uri, ipfsGateway);
    if (served !== undefined && registryContentHash(served) === hash) return binToUtf8(served);
  }
  return undefined;
}

// A served file read as a registry, or undefined when it is not one: anything the wallet fetched
// from a published location is a stranger's bytes until the schema says otherwise.
function parseRegistry(content: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return undefined;
  }
  const registry = MetadataRegistrySchema.safeParse(parsed);
  return registry.success ? registry.data : undefined;
}

// The authbases a registry names its identities by, which is how a chain that carries no token
// is named: each resolved forward, the one ending at the coin in question is the identity
export function registryAuthbases(content: string): string[] {
  const registry = parseRegistry(content);
  if (!registry) return [];
  return Object.keys(registry.identities ?? {}).filter(authbase => /^[0-9a-f]{64}$/.test(authbase));
}

// What the wallet reads out of a registry to say what an update changes. Undefined when the file
// is not a registry, or names no identity for this authbase, which is the wrong-file mistake.
export interface RegistrySummary {
  name: string;
  symbol?: string;
  decimals?: number;
  iconUri?: string;
  snapshots: string[]; // the identity history timestamps, oldest first
}

export function summarizeRegistry(content: string, authbase: string): RegistrySummary | undefined {
  const registry = parseRegistry(content);
  const history = registry?.identities?.[authbase];
  if (!history) return undefined;
  const snapshots = Object.keys(history).sort();
  const latest = snapshots.length ? history[snapshots[snapshots.length - 1]!] : undefined;
  if (!latest) return undefined;
  return {
    name: latest.name,
    ...(latest.token?.symbol !== undefined ? { symbol: latest.token.symbol } : {}),
    ...(latest.token?.decimals !== undefined ? { decimals: latest.token.decimals } : {}),
    ...(latest.uris?.icon !== undefined ? { iconUri: latest.uris.icon } : {}),
    snapshots,
  };
}

// The registry's current word on a token, in the form the indexer answers with: the latest snapshot
// not after now. Undefined when it says nothing usable of this category, decimals the wallet cannot
// read included, since those would misread every amount. The NFT types are left out: they are the
// indexer's to serve, per commitment.
export function tokenMetadataOf(content: string, category: string): BcmrTokenMetadata | undefined {
  const history = parseRegistry(content)?.identities?.[category];
  if (!history) return undefined;
  const currentTimestamp = Object.keys(history)
    .filter(timestamp => Date.parse(timestamp) <= Date.now())
    .sort()
    .pop();
  const snapshot = currentTimestamp ? history[currentTimestamp] : undefined;
  if (snapshot?.token?.category !== category) return undefined;
  const metadata = PublishedTokenMetadataSchema.safeParse({
    name: snapshot.name,
    description: snapshot.description,
    token: { category, symbol: snapshot.token.symbol, decimals: snapshot.token.decimals },
    uris: snapshot.uris,
  });
  return metadata.success ? metadata.data : undefined;
}

// The differences an update makes that holders will see, and the ones the wallet warns about.
export interface RegistryDiff {
  changed: { field: 'name' | 'symbol' | 'decimals' | 'icon'; from: string; to: string }[];
  droppedSnapshots: string[]; // history the current publication has and the new file does not
}

export function diffRegistries(current: RegistrySummary, candidate: RegistrySummary): RegistryDiff {
  const fields = [
    { field: 'name' as const, from: current.name, to: candidate.name },
    { field: 'symbol' as const, from: current.symbol, to: candidate.symbol },
    { field: 'decimals' as const, from: current.decimals, to: candidate.decimals },
    { field: 'icon' as const, from: current.iconUri, to: candidate.iconUri },
  ];
  return {
    changed: fields
      .filter(entry => entry.from !== entry.to)
      .map(entry => ({ field: entry.field, from: String(entry.from ?? ''), to: String(entry.to ?? '') })),
    // the common generator writes a fresh single-snapshot registry, which silently drops the
    // identity's history rather than appending to it
    droppedSnapshots: current.snapshots.filter(snapshot => !candidate.snapshots.includes(snapshot)),
  };
}
