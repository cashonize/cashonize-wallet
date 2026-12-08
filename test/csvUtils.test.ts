import { csvEscape, historyToCsv } from "../src/utils/history/csvUtils";
import type { TransactionHistoryItem } from "@cashonize/bch-wallet-lib";
import type { BcmrTokenMetadata } from "../src/interfaces/interfaces";

const categoryA = "aabbccdd".repeat(8);
const categoryB = "11223344".repeat(8);

const makeTx = (overrides: Partial<TransactionHistoryItem>): TransactionHistoryItem => ({
  hash: "txhash123",
  blockHeight: 800000,
  timestamp: 1700000000, // 2023-11-14T22:13:20.000Z
  size: 250,
  fee: 300,
  balance: 150_000_000,
  valueChange: -50_000_000,
  inputs: [],
  outputs: [],
  tokenAmountChanges: [],
  ...overrides,
});

const registries = {
  [categoryA]: { token: { symbol: "FURU", decimals: 2 } },
  [categoryB]: { token: { symbol: "=cmd|' /C calc'!A0", decimals: 0 } },
} as unknown as Record<string, BcmrTokenMetadata>;

describe('csvEscape', () => {
  it('should leave plain fields unchanged', () => {
    expect(csvEscape("plain text")).toBe("plain text");
  })
  it('should quote fields containing commas and escape embedded quotes', () => {
    expect(csvEscape("a,b")).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
  })
})

// Direction info is precomputed by the history view in the real app
const sentTx = () => ({ direction: "Sent", dapp: false });

describe('historyToCsv', () => {
  it('should write the header with the given BCH unit', () => {
    expect(historyToCsv([], undefined, "tBCH", {}, sentTx))
      .toBe("Date (UTC),Transaction Id,Amount (tBCH),Balance (tBCH),Token Changes,Direction,dApp,Note");
  })
  it('should format the date as ISO UTC and amounts with 8 decimals', () => {
    const csv = historyToCsv([makeTx({})], undefined, "BCH", {}, sentTx);
    expect(csv.split("\r\n")[1]).toBe("2023-11-14T22:13:20.000Z,txhash123,-0.50000000,1.50000000,,Sent,,");
  })
  it('should mark unconfirmed transactions as pending', () => {
    const pendingTx = makeTx({});
    delete pendingTx.timestamp;
    const csv = historyToCsv([pendingTx], undefined, "BCH", {}, sentTx);
    expect(csv).toContain("pending,txhash123");
  })
  it('should apply token symbol and decimals from the registry', () => {
    const tx = makeTx({ tokenAmountChanges: [{ category: categoryA, amount: 12345n, nftAmount: -1n }] });
    const csv = historyToCsv([tx], registries, "BCH", {}, sentTx);
    expect(csv).toContain("FURU +123.45; FURU NFT -1");
  })
  it('should fall back to the category prefix for unknown tokens', () => {
    const tx = makeTx({ tokenAmountChanges: [{ category: categoryA, amount: -5n, nftAmount: 0n }] });
    const csv = historyToCsv([tx], undefined, "BCH", {}, sentTx);
    expect(csv).toContain("aabbccdd -5");
  })
  it('should strip formula-injection characters from token symbols', () => {
    const tx = makeTx({ tokenAmountChanges: [{ category: categoryB, amount: 1n, nftAmount: 0n }] });
    const csv = historyToCsv([tx], registries, "BCH", {}, sentTx);
    expect(csv).not.toContain("=cmd");
    expect(csv).not.toContain("|");
    expect(csv).toContain("cmdCcalcA0 +1");
  })
  it('should never start a token-changes cell with a sign', () => {
    const signed = { [categoryA]: { token: { symbol: "-A1", decimals: 0 } } } as unknown as Record<string, BcmrTokenMetadata>;
    const tx = makeTx({ tokenAmountChanges: [{ category: categoryA, amount: -1n, nftAmount: 0n }] });
    const tokenCell = historyToCsv([tx], signed, "BCH", {}, sentTx).split("\r\n")[1]!.split(",")[4];
    expect(tokenCell).toBe("A1 -1");
  })
  it('should fall back to the category prefix when nothing of the symbol is left', () => {
    const stripped = { [categoryA]: { token: { symbol: "-._", decimals: 0 } } } as unknown as Record<string, BcmrTokenMetadata>;
    const tx = makeTx({ tokenAmountChanges: [{ category: categoryA, amount: -1n, nftAmount: 0n }] });
    const tokenCell = historyToCsv([tx], stripped, "BCH", {}, sentTx).split("\r\n")[1]!.split(",")[4];
    expect(tokenCell).toBe("aabbccdd -1");
  })
  it('should write the direction label and dapp marker columns', () => {
    const csv = historyToCsv([makeTx({})], undefined, "BCH", {}, () => ({ direction: "Combined", dapp: true }));
    expect(csv.split("\r\n")[1]).toBe("2023-11-14T22:13:20.000Z,txhash123,-0.50000000,1.50000000,,Combined,dApp,");
  })
  it('should include the note for a transaction and escape it', () => {
    const csv = historyToCsv([makeTx({})], undefined, "BCH", { txhash123: 'rent, "march"' }, sentTx);
    expect(csv.split("\r\n")[1]).toBe('2023-11-14T22:13:20.000Z,txhash123,-0.50000000,1.50000000,,Sent,,"rent, ""march"""');
  })
})
