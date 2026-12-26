<script setup lang="ts">
  import { ref, watch } from 'vue'
  import { useAppLockStore } from 'src/stores/appLockStore'
  import { useEncryptionStore } from 'src/stores/encryptionStore'
  import { caughtErrorToString } from 'src/utils/errorHandling'
  import AppLockScreen from 'src/components/appLockScreen.vue'
  import HeaderLogo from 'src/components/general/headerLogo.vue'
  const appLock = useAppLockStore()
  const encryption = useEncryptionStore()

  // A locked app does not load the wallet until its first unlock, so nothing signs or answers a
  // dApp behind the lock screen. A later lock only covers the app that is already running.
  const opened = ref(false)
  // whether the wallets are encrypted is in IndexedDB, so it is known only a moment after the start
  const ready = ref(false)
  const startError = ref<string>()
  watch(() => ready.value && !appLock.locked, (open) => { if (open) opened.value = true })
  encryption.load().then(() => {
    if (encryption.enabled) appLock.lock()
    ready.value = true
  }).catch((error: unknown) => { startError.value = caughtErrorToString(error) })

  // time out of sight after which coming back asks for the PIN again
  const autoLockMs = 5 * 60_000
  let hiddenSince: number | undefined
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenSince = Date.now()
      return
    }
    if (hiddenSince !== undefined && Date.now() - hiddenSince >= autoLockMs) appLock.lock()
    hiddenSince = undefined
  })
</script>

<template>
  <suspense v-if="opened">
    <router-view />
    <!-- the wallet page's header while it loads the wallet, so the logo stays put after the lock screen -->
    <template #fallback>
      <header><HeaderLogo /></header>
    </template>
  </suspense>
  <template v-else>
    <header><HeaderLogo /></header>
    <p v-if="startError" role="alert" style="text-align: center;">{{ startError }}</p>
  </template>
  <AppLockScreen v-if="ready && appLock.locked" />
</template>
