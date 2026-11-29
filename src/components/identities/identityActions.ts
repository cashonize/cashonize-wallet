// The frame every operation on the identities page runs in, shared by the page and its cards.
// One form open at a time across the whole list, and one operation in flight across the page:
// these are deliberate, one-at-a-time operations, and a card with four open forms says otherwise.

import type { InjectionKey, Ref } from 'vue'
import { displayAndLogError } from 'src/utils/errorHandling'
import { handleTransactionBroadcastSuccess } from 'src/utils/txHelpers'

export type CardAction = 'publish' | 'issue' | 'addToReserve' | 'transfer' | 'transferKey' | 'remove'
export interface OpenAction { category: string; action: CardAction }

export interface Outcome { txId: string; message: string; title: string }

// The page's own state, handed to its cards directly rather than through each card: an action
// that takes its card off the page, a remove or a transfer, still ends on the page's state
export interface IdentityActionState {
  openAction: Ref<OpenAction | undefined>;
  runningAction: Ref<string | undefined>;
}
export const identityActionStateKey: InjectionKey<IdentityActionState> = Symbol('identityActionState')

// The broadcast reported when a spend went through, an error shown rather than thrown. Each
// handler keeps its own validation, confirmation and outputs, and returns nothing when the user
// declined or when the action was not a spend.
export async function runIdentityAction(
  runningAction: Ref<string | undefined>,
  action: string,
  operate: () => Promise<Outcome | void>,
  closeForm?: () => void,
): Promise<void> {
  if (runningAction.value) return
  runningAction.value = action
  try {
    const outcome = await operate()
    if (!outcome) return
    closeForm?.()
    await handleTransactionBroadcastSuccess(outcome.message, outcome.txId, outcome.title)
  } catch (error) {
    displayAndLogError(error)
  } finally {
    runningAction.value = undefined
  }
}
