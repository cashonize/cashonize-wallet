import type { TransactionHistoryItem } from "@cashonize/bch-wallet-lib";
import type { BcmrTokenMetadata } from "src/interfaces/interfaces";
import { i18n } from "src/boot/i18n";
import { formatTokenAmountFromBigInt } from "src/utils/utils";

const { t } = i18n.global;

const SATS_PER_BCH = 100_000_000;

type TokenAmountChange = TransactionHistoryItem["tokenAmountChanges"][number];

// Quote a field (and double any embedded quotes) when it contains a comma, quote or
// newline, so it survives as a single cell. Follows RFC 4180.
export function csvEscape(field: string): string {
  return /[",\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
}

// Spreadsheet apps read a cell starting with = + - @ as a formula. A token-changes cell starts
// with the symbol, which comes from attacker-controlled metadata.
function sanitizeSymbol(symbol: string): string {
  return symbol.replace(/[^a-zA-Z0-9._-]/g, "").replace(/^[._-]+/, "");
}

// Prefix positive amounts with "+" so the direction of every change is explicit.
function withSign(amount: number | bigint): string {
  return amount > 0 ? `+${amount}` : `${amount}`;
}

// Render one token's fungible and/or NFT change as e.g. "FURU +123.45; FURU NFT -1".
function formatTokenChange(
  tokenChange: TokenAmountChange,
  bcmrRegistries: Record<string, BcmrTokenMetadata> | undefined
): string {
  const tokenMetadata = bcmrRegistries?.[tokenChange.category]?.token;
  const categoryPrefix = tokenChange.category.slice(0, 8);
  const symbol = sanitizeSymbol(tokenMetadata?.symbol ?? categoryPrefix) || categoryPrefix;
  const decimals = tokenMetadata?.decimals ?? 0;

  const parts: string[] = [];
  // Show the fungible change for any nonzero amount. When there is no NFT change either,
  // still show it (as "SYMBOL 0") so an entry never renders as an empty cell.
  if (tokenChange.amount !== 0n || tokenChange.nftAmount === 0n) {
    const amount = formatTokenAmountFromBigInt(tokenChange.amount, decimals);
    parts.push(`${symbol} ${tokenChange.amount > 0n ? '+' : ''}${amount}`);
  }
  if (tokenChange.nftAmount !== 0n) {
    parts.push(`${symbol} NFT ${withSign(tokenChange.nftAmount)}`);
  }
  return parts.join("; ");
}

// Direction and dapp classification are computed by the caller: they need the
// wallet's own addresses and translated labels, which don't belong in this utility
export interface TxDirectionInfo {
  direction: string;
  dapp: boolean;
}

export function historyToCsv(
  history: TransactionHistoryItem[],
  bcmrRegistries: Record<string, BcmrTokenMetadata> | undefined,
  bchUnit: string,
  txNotes: Record<string, string>,
  getDirectionInfo: (tx: TransactionHistoryItem) => TxDirectionInfo
): string {
  const header = [
    t("history.csv.date"),
    t("history.csv.transactionId"),
    t("history.csv.amount", { unit: bchUnit }),
    t("history.csv.balance", { unit: bchUnit }),
    t("history.csv.tokenChanges"),
    t("history.csv.direction"),
    t("history.csv.dapp"),
    t("history.csv.note"),
  ];
  const rows = history.map(tx => {
    const directionInfo = getDirectionInfo(tx);
    return [
      tx.timestamp ? new Date(tx.timestamp * 1000).toISOString() : t("history.pending"),
      tx.hash,
      (tx.valueChange / SATS_PER_BCH).toFixed(8),
      (tx.balance / SATS_PER_BCH).toFixed(8),
      tx.tokenAmountChanges.map(change => formatTokenChange(change, bcmrRegistries)).join("; "),
      directionInfo.direction,
      directionInfo.dapp ? t("history.dapp") : "",
      txNotes[tx.hash] ?? "",
    ];
  });
  return [header, ...rows]
    .map(row => row.map(csvEscape).join(","))
    .join("\r\n");
}
