<script setup lang="ts">
  // What the app shows while locked: it lies over everything, dialogs and notifications included
  import { computed, onMounted, onUnmounted, ref } from 'vue'
  import { useI18n } from 'vue-i18n'
  import { useAppLockStore } from 'src/stores/appLockStore'
  import { useEncryptionStore } from 'src/stores/encryptionStore'
  import PinEntry from './general/PinEntry.vue'
  import PasswordEntry from './general/PasswordEntry.vue'
  import HeaderLogo from './general/headerLogo.vue'
  const appLock = useAppLockStore()
  const encryption = useEncryptionStore()
  const { t } = useI18n()

  const screen = ref<HTMLElement>()
  const entry = ref<{ focus: () => void }>()
  const showForgot = ref(false)

  // Encrypted wallets need their password once per start; after that a PIN is enough
  const asksPassword = computed(() => encryption.enabled && (!encryption.opened || !appLock.enabled))
  // A wallet another tab encrypted while encryption was turned off and on again opens with the
  // password from before only
  const asksEarlier = ref(false)
  function openFirstTime() {
    appLock.open()
    encryption.reportProblems()
  }
  async function unlockWithPassword(password: string) {
    const firstTime = !encryption.opened
    if (!await encryption.unlock(password)) return false
    if (!firstTime) appLock.open()
    else if (encryption.needEarlierPassword.length > 0) asksEarlier.value = true
    else openFirstTime()
    return true
  }
  async function unlockEarlier(password: string) {
    const opened = await encryption.unlockEarlier(password)
    if (encryption.needEarlierPassword.length === 0) openFirstTime()
    return opened
  }

  // the PIN field takes over when the prompt is left without passing it
  async function tryBiometrics() {
    if (!await appLock.unlockWithBiometrics()) entry.value?.focus()
  }

  // Everything else on the page is made inert while the screen shows, a dialog opened meanwhile
  // included, so neither the keyboard nor a dialog's own focus trap reaches past it
  const madeInert = new Set<Element>()
  function makeOthersInert() {
    for (const element of document.body.children) {
      if (element === screen.value || element.hasAttribute('inert')) continue
      element.setAttribute('inert', '')
      madeInert.add(element)
    }
  }
  const observer = new MutationObserver(makeOthersInert)
  // keys typed with nothing focused stay here too, away from Quasar's Escape handling
  function keepKeys(event: KeyboardEvent) {
    if (event.target instanceof Node && screen.value?.contains(event.target)) return
    event.stopPropagation()
  }
  onMounted(() => {
    makeOthersInert()
    observer.observe(document.body, { childList: true })
    // only now, as an open dialog's focus trap took the focus back until it was made inert
    entry.value?.focus()
    document.addEventListener('keydown', keepKeys, true)
    if (appLock.biometrics && !asksPassword.value) void tryBiometrics()
  })
  onUnmounted(() => {
    observer.disconnect()
    for (const element of madeInert) element.removeAttribute('inert')
    document.removeEventListener('keydown', keepKeys, true)
  })
</script>

<template>
  <Teleport to="body">
  <div ref="screen" class="lock-screen" @click.self="entry?.focus()">
    <HeaderLogo />
    <div class="lock-card">
      <span class="lock-badge"><q-icon name="lock" size="28px" /></span>
      <template v-if="asksEarlier">
        <div class="lock-title">{{ t('encryption.earlierTitle', { wallets: encryption.needEarlierPassword.join(', ') }) }}</div>
        <PasswordEntry
          key="earlier" ref="entry" :check="unlockEarlier" :submit-label="t('appLock.unlockButton')"
          :cancel-label="t('encryption.skip')" @cancel="openFirstTime()"
        />
      </template>
      <template v-else-if="asksPassword">
        <div class="lock-title">{{ t('encryption.lockedTitle') }}</div>
        <PasswordEntry key="password" ref="entry" :check="unlockWithPassword" :submit-label="t('appLock.unlockButton')" />
      </template>
      <template v-else>
        <div class="lock-title">{{ t('appLock.lockedTitle') }}</div>
        <PinEntry ref="entry" :check="appLock.unlock" :submit-label="t('appLock.unlockButton')" />
      </template>
      <button v-if="appLock.biometrics && !asksPassword" type="button" class="plain-button lock-link lock-biometrics" @click="tryBiometrics()">
        <q-icon name="fingerprint" size="20px" /> {{ t('appLock.useBiometrics') }}
      </button>
    </div>
    <div class="lock-forgot">
      <button type="button" class="plain-button lock-link lock-forgot-link" :aria-expanded="showForgot" @click="showForgot = !showForgot">{{ asksPassword ? t('encryption.forgotPassword') : t('appLock.forgotPin') }}</button>
      <div v-if="showForgot" class="description">{{ asksPassword ? t('encryption.forgotPasswordHint') : t('appLock.forgotPinHint') }}</div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
/* above Quasar's dialogs (6000) and notifications (9500) */
.lock-screen {
  position: fixed;
  inset: 0;
  z-index: 10000;
  display: flex;
  flex-direction: column;
  align-items: center;
  /* the logo stands where the wallet page's header has it, so unlocking does not move it */
  padding: calc(15px + var(--safe-area-inset-top, 0px)) 20px 20px;
  overflow-y: auto;
  background: var(--bg-color);
  color: var(--font-color);
}
.lock-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  max-width: 340px;
  margin-top: 7vh;
  padding: 26px 20px 22px;
  border: 1px solid var(--surface-line);
  border-radius: 12px;
}
.lock-badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  background: var(--color-primary);
  color: #fff;
}
.lock-title {
  margin: 16px 0 10px;
  font-weight: 600;
  text-align: center;
}
/* the quiet ways around the PIN field: the unlock button is the one thing in the brand colour */
.lock-link {
  cursor: pointer;
}
.lock-link:hover {
  text-decoration: underline;
}
.lock-biometrics {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  padding: 8px 16px;
}
.lock-forgot {
  max-width: 340px;
  margin-top: 8px;
  font-size: smaller;
  text-align: center;
}
/* a touch target of its own size, not of the text's */
.lock-forgot-link {
  display: inline-block;
  padding: 12px 16px;
  color: grey;
}
.lock-forgot .description {
  margin-top: 0;
}
</style>
