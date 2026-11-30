// The May 2027 upgrade takes blocks from ten minutes to one. As in the node, its rules hold from
// the first block whose parent's median time past has reached the activation time.
import type { AppNetwork } from 'src/utils/wallet/networks'

export const oneMinuteBlocksActivationTime: Record<AppNetwork, number> = {
  mainnet: 1810382400, // 15 May 2027 12:00 UTC
  chipnet: 1794744000, // 15 November 2026 12:00 UTC
  testnet4: 1810382400,
};

// how many of the latest blocks' times the median is taken over
export const medianTimeSpan = 11;

export function medianTimePast(timestamps: number[]): number {
  const sorted = [...timestamps].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}
