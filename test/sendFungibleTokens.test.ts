import { describe, expect, it, vi } from 'vitest'

const category = 'aa'.repeat(32)
const store = {
  spendableBalance: 10_000n,
  wallet: { networkPrefix: 'bitcoincash' },
  bcmrRegistries: {},
  tokenList: [{ category, amount: 500_000_000n }],
  getTokenDecimals: vi.fn<(category: string) => number | undefined>(),
  retryTokenMetadata: vi.fn(),
  spend: { send: vi.fn() },
}
vi.mock('src/stores/store', () => ({ useStore: () => store }))
vi.mock('src/stores/settingsStore', () => ({ useSettingsStore: () => ({ confirmBeforeSending: false, currency: 'usd' }) }))
vi.mock('src/utils/txHelpers', () => ({ confirmSend: vi.fn(), notifySending: vi.fn(), handleTransactionBroadcastSuccess: vi.fn() }))
vi.mock('src/utils/defi/tokenFiatValue', () => ({ shownTokenFiatValue: () => null }))
vi.mock('src/utils/payments/recipientAddress', () => ({ validateTokenRecipientAddress: (address: string) => address }))

const { sendFungibleTokens } = await import('../src/utils/payments/sendFungibleTokens')

// the invariant docs/token-metadata.md is about: a typed amount is never read with guessed decimals
describe('sendFungibleTokens', () => {
  it('refuses a typed amount while the decimals are unknown, and looks the token up again', async () => {
    store.getTokenDecimals.mockReturnValue(undefined)

    await expect(sendFungibleTokens(category, 'bitcoincash:zrecipient', '5', () => {})).rejects.toThrow(/metadata has not loaded/)
    expect(store.retryTokenMetadata).toHaveBeenCalledWith(category)
    expect(store.spend.send).not.toHaveBeenCalled()
  })
})
