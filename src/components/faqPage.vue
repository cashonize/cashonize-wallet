<script setup lang="ts">
  // Short answers to what is particular to Bitcoin Cash and to this wallet, each pointing at the
  // tool that solves it. Not a manual: general crypto questions are left to the wider web.
  import BackRow from 'src/components/general/BackRow.vue'
  import { computed, nextTick, ref, watch } from 'vue'
  import { useStore } from 'src/stores/store'
  import { useSettingsStore } from 'src/stores/settingsStore'
  import { useIdentitiesStore } from 'src/stores/identitiesStore'
  import { menuSectionViewBase } from 'src/stores/constants'
  import { useI18n } from 'vue-i18n'

  const store = useStore()
  const settingsStore = useSettingsStore()
  const identitiesStore = useIdentitiesStore()
  const { t } = useI18n()

  // where the wallet lives, and so how it is lost, differs per platform
  let losingDeviceVariant: 'losingDevice.browser' | 'losingDevice.mobile' | 'losingDevice.desktop' = 'losingDevice.browser'
  if (import.meta.env.QUASAR_CAPACITOR_MODE) losingDeviceVariant = 'losingDevice.mobile'
  if (import.meta.env.QUASAR_ELECTRON_MODE) losingDeviceVariant = 'losingDevice.desktop'

  // WizardConnect needs an HD wallet, so which connection methods there are depends on the wallet;
  // the page is kept alive across a wallet switch
  const dappConnections = computed(() => {
    if (settingsStore.getWalletType(store.activeWalletName) === 'hd') {
      return { id: 'dappConnections.hd', tool: { view: 4, label: 'nav.connect' } };
    }
    return { id: 'dappConnections.single', tool: { view: menuSectionViewBase + 5, label: 'settings.menu.manageWallets' } };
  });

  // What sends the reader on differs the same way: an HD wallet has the addresses page, which
  // shows where its keys are revealed, and a single address wallet can become an HD wallet
  const revealedKeys = computed(() => {
    if (settingsStore.getWalletType(store.activeWalletName) === 'hd') {
      return { id: 'revealedKeys', more: true, tool: { view: 10, label: 'settings.menu.hdAddresses' } };
    }
    return { id: 'revealedKeys', more: true, tool: { view: menuSectionViewBase + 5, label: 'settings.menu.manageWallets' } };
  });

  // A page that refers to an answer opens the FAQ on it. Immediate, as the value is set before
  // the first visit. Cleared first, so an answer the reader closed since opens again.
  const openQuestion = ref(undefined as (undefined | string));
  watch(() => store.pendingFaqQuestion, async (question) => {
    if (!question) return;
    store.pendingFaqQuestion = undefined;
    openQuestion.value = undefined;
    await nextTick();
    openQuestion.value = question;
  }, { immediate: true });

  // `more` is detail most readers can skip, folded under a title of its own where it belongs in
  // the answer, which goes on after it with its closing.
  // `tool` is the view an answer sends the reader to, named by its menu page label; `learn` opens
  // the identities page on its explainer rather than its list
  const questions = computed(() => [
    { id: losingDeviceVariant },
    { id: 'addressChanged' },
    { id: 'bchForTokens' },
    { id: 'tokenSupport', tool: { view: 20, label: 'settings.menu.addressConverter' } },
    { id: 'imposterToken' },
    { id: 'metadataChange', tool: { view: 19, label: 'identities.learn.title', learn: true } },
    { id: 'tokenValue', tool: { view: menuSectionViewBase + 7, label: 'settings.menu.tokenSettings' } },
    dappConnections.value,
    { id: 'utxos', tool: { view: 7, label: 'settings.menu.utxoManagement' } },
    revealedKeys.value,
  ])
  function openTool(tool: { view: number, learn?: boolean }) {
    if (tool.learn) identitiesStore.requestLearn();
    store.changeView(tool.view);
  }
</script>

<template>
  <fieldset class="item" style="padding-bottom: 20px;">
    <legend>{{ t('faq.title') }}</legend>
    <BackRow @click="store.goBack()" />

    <div class="description" style="margin-bottom: 10px;">{{ t('faq.description') }}</div>

    <details v-for="question in questions" :key="question.id" :open="question.id === openQuestion" class="faq-item">
      <summary>{{ t(`faq.questions.${question.id}.question`) }}</summary>
      <div class="faq-answer">
        <div class="faq-text">{{ t(`faq.questions.${question.id}.answer`) }}</div>
        <details v-if="'more' in question" class="aside-fold">
          <summary>{{ t(`faq.questions.${question.id}.moreTitle`) }}</summary>
          <div>{{ t(`faq.questions.${question.id}.more`) }}</div>
        </details>
        <div v-if="'more' in question" class="faq-text">{{ t(`faq.questions.${question.id}.closing`) }}</div>
        <div v-if="'tool' in question" class="faq-tool">
          <button type="button" class="plain-button action-link" @click="openTool(question.tool)">{{ t(question.tool.label) }} →</button>
        </div>
      </div>
    </details>
  </fieldset>
</template>

<style scoped>
.faq-item {
  border-bottom: 1px solid var(--surface-line);
}
.faq-item > summary {
  display: list-item;
  padding: 12px 4px;
  font-weight: 500;
  cursor: pointer;
}
.faq-answer {
  max-width: 70ch;
  padding: 0 4px 14px 21px;
  line-height: 1.5;
}
/* an answer's paragraphs are blank lines in its text */
.faq-text {
  white-space: pre-line;
}
.faq-tool {
  margin-top: 8px;
}
</style>
