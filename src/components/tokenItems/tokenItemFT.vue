<script setup lang="ts">
  import { ref, toRefs, computed, watch } from 'vue';
  import QrCodeDialog from '../qr/qrCodeScanDialog.vue';
  import QrScanButton from '../qr/qrScanButton.vue';
  import OwnAddressNote from 'src/components/general/OwnAddressNote.vue';
  import TokenIcon from '../general/TokenIcon.vue';
  import TokenFiatValue from '../general/TokenFiatValue.vue';
  import tokenInfoPanel from './tokenInfoPanel.vue'
  import type { TokenDataFT, TokenActionType } from "src/interfaces/interfaces"
  import { copyToClipboard, formatFiatAmount, formatNumber, satsToBch, parseTokenAmountToBigInt, formatTokenAmountFromBigInt, formatTokenAmount, hiddenAmount } from 'src/utils/utils';
  import { toTypedAmount } from 'src/utils/numberFormat';
  import { useStore } from 'src/stores/store'
  import { useSettingsStore } from 'src/stores/settingsStore'
  import { useIdentitiesStore } from 'src/stores/identitiesStore'
  import { parseTokenPaymentRequest } from 'src/utils/payments/paymentRequest'
  import { getCashAddressScanError } from 'src/utils/payments/recipientAddress'
  import { sendFungibleTokens } from 'src/utils/payments/sendFungibleTokens'
  import { confirmDialog, notifySending, handleTransactionBroadcastSuccess } from 'src/utils/txHelpers'
  import { displayAndLogError } from 'src/utils/errorHandling'
  import { shownTokenFiatValue } from 'src/utils/defi/tokenFiatValue'
  import { useI18n } from 'vue-i18n'
  const store = useStore()
  const settingsStore = useSettingsStore()
  const identitiesStore = useIdentitiesStore()
  const { t } = useI18n()
  import { useWindowSize } from 'src/utils/composables'
  const { width } = useWindowSize();

  const props = defineProps<{
    tokenData: TokenDataFT,
  }>()
  const { tokenData } = toRefs(props);

  // truncate the tokenId display to keep it on a single line for the screen width
  const tokenIdDisplay = computed(() => {
    const category = tokenData.value.category;
    if (width.value < 390) return `${category.slice(0, 8)}...${category.slice(-4)}`;
    if (width.value < 480) return `${category.slice(0, 10)}...${category.slice(-8)}`;
    return `${category.slice(0, 20)}...${category.slice(-8)}`;
  });

  const displaySendTokens = ref(false);
  const displayBurnFungibles = ref(false);
  const displayTokenInfo = ref(false);
  const tokenSendAmount = ref("");
  const destinationAddr = ref("");
  const showQrCodeDialog = ref(false);
  const burnAmountFTs = ref("");
  // read from the store, not copied once: the row can render before its category's metadata arrives
  const tokenMetaData = computed(() => store.bcmrRegistries[tokenData.value.category]);
  // the decimals the forms read typed amounts in, so what is shown beside them reads the same
  const tokenDecimals = computed(() => store.getTokenDecimals(tokenData.value.category));
  watch([displaySendTokens, displayBurnFungibles], ([send, burn]) => {
    if (send || burn) store.retryTokenMetadata(tokenData.value.category);
  });

  const heldIdentityLine = computed(() => identitiesStore.heldIdentityLine(tokenData.value.category));
  // what the wallet holds of the category, shown whole; sends and burns measure against the
  // spendable amount, which is what tokenData.amount is
  const heldBack = computed(() => tokenData.value.heldBack ?? 0n);
  const holding = computed(() => tokenData.value.amount + heldBack.value);
  const heldBackLine = computed(() => {
    const symbol = tokenMetaData.value?.token?.symbol ?? '';
    return t('wallet.reservedBalance', { amount: `${formatTokenAmount(heldBack.value, tokenDecimals.value)} ${symbol}`.trim() });
  });
  const activeAction = ref<TokenActionType | null>(null);
  const starAnimating = ref(false);

  function toggleFavorite() {
    store.toggleFavorite(tokenData.value.category);
    starAnimating.value = true;
  }

  const tokenName = computed(() => {
    return tokenMetaData.value?.name;
  })

  // Fiat value of fungible token holdings using Cauldron DEX price data, at the store's BCH rate
  const holdingsFiatValue = computed(() => {
    return shownTokenFiatValue(tokenData.value.category, holding.value);
  });

  // The BCH in the token's Cauldron pools, which the value above goes by: it is shown only from
  // enough of it, and never as more than the pools hold. The indexer sums each side over all of
  // the token's pools; the price is one side over the other.
  const cauldronLiquidity = computed(() => {
    if (!settingsStore.showCauldronFTValue) return undefined;
    const pools = store.cauldronPrices?.[tokenData.value.category];
    if (!pools) return undefined;
    const bch = satsToBch(pools.satoshis);
    const amount = `${formatNumber(bch, 2)} ${store.network === 'mainnet' ? 'BCH' : 'tBCH'}`;
    let fiat: string | undefined;
    if (store.network === 'mainnet' && store.exchangeRate !== undefined) {
      fiat = `(${formatFiatAmount(bch * store.exchangeRate, settingsStore.currency)})`;
    }
    return { value: pools.hasSufficientLiquidity ? amount : t('tokenItem.info.cauldronLiquidityThin', { amount }), fiat };
  });
  // a section of its own in the info panel: market data, not what the token's creator published
  const cauldronSection = computed(() => {
    if (!cauldronLiquidity.value) return [];
    const facts: { label: string, value: string, note?: string }[] = [{ label: t('tokenItem.info.cauldronLiquidity'), value: cauldronLiquidity.value.value }];
    if (cauldronLiquidity.value.fiat) facts[0]!.note = cauldronLiquidity.value.fiat;
    const pooledTokens = store.cauldronPrices?.[tokenData.value.category]?.tokenAmount;
    if (pooledTokens !== undefined) {
      // a sum the indexer sends as a json number, close enough to read at any size
      const amount = formatTokenAmount(BigInt(Math.round(pooledTokens)), tokenDecimals.value);
      facts.push({ label: t('tokenItem.info.cauldronTokens'), value: `${amount} ${tokenMetaData.value?.token?.symbol ?? ''}`.trim() });
    }
    return [{ title: t('tokenItem.info.cauldronSection'), facts }];
  });

  // Fungible token specific functionality
  function maxTokenAmount(tokenSend:boolean){
    if(!tokenData.value?.amount) return // should never happen
    const decimals = tokenDecimals.value;
    if (decimals === undefined) return;
    const targetState = tokenSend? tokenSendAmount : burnAmountFTs;
    targetState.value = toTypedAmount(formatTokenAmountFromBigInt(tokenData.value.amount, decimals));
  }
  function parseAddrParams(){
    const parsed = parseTokenPaymentRequest(destinationAddr.value, tokenData.value.category);
    if(!parsed) return;
    destinationAddr.value = parsed.address;

    // Auto-fill the amount from a token payment request for this category
    const decimals = tokenDecimals.value;
    if(parsed.category && parsed.fungibleAmount !== undefined && decimals !== undefined){
      tokenSendAmount.value = toTypedAmount(formatTokenAmountFromBigInt(parsed.fungibleAmount, decimals));
    }
  }
  const qrDecode = (content: string) => {
    destinationAddr.value = content;
    parseAddrParams();
  }
  const qrFilter = (content: string) => getCashAddressScanError(content, store.wallet.networkPrefix) ?? true;
  async function sendTokens(){
    if (activeAction.value) return;
    activeAction.value = 'sending';
    try{
      await sendFungibleTokens(tokenData.value.category, destinationAddr.value, tokenSendAmount.value, () => {
        tokenSendAmount.value = "";
        destinationAddr.value = "";
        displaySendTokens.value = false;
      });
    }catch(error){
      displayAndLogError(error)
    } finally {
      activeAction.value = null;
    }
  }
  async function burnFungibles(){
    if (activeAction.value) return;
    activeAction.value = 'burning';
    try {
      if((store.spendableBalance ?? 0n) < 550n) throw new Error(t('tokenItem.errors.needBchForFee'));
      if(!burnAmountFTs?.value) throw new Error(t('tokenItem.errors.amountMustBeInteger'));
      const decimals = tokenDecimals.value;
      if (decimals === undefined) throw new Error(t('tokenItem.errors.decimalsUnknown'));
      const amountTokensInt = parseTokenAmountToBigInt(burnAmountFTs.value, decimals);
      if(amountTokensInt <= 0n) throw new Error(t('tokenItem.errors.noValidAmount'));
      if(amountTokensInt > tokenData.value.amount) throw new Error(t('tokenItem.errors.insufficientBalance'));
      const category = tokenData.value.category;

      const amountBurnFormatted = formatTokenAmount(amountTokensInt, decimals)
      const tokenSymbol = tokenMetaData.value?.token?.symbol ?? t('tokenItem.tokens')
      const confirmed = await confirmDialog(
        t('tokenItem.dialogs.burnTokens.title'),
        t('tokenItem.dialogs.burnTokens.message', { amount: amountBurnFormatted, symbol: tokenSymbol }),
        t('tokenItem.dialogs.burnTokens.burnButton'),
        'red'
      )
      if (!confirmed) return

      notifySending();
      const { txId } = await store.spend.tokenBurn({
          category: category,
          amount: amountTokensInt,
        },
        "burn", // optional OP_RETURN message
      );
      const displayId = `${category.slice(0, 20)}...${category.slice(-8)}`;
      let alertMessage = t('tokenItem.alerts.burnedTokensNoSymbol', { amount: amountBurnFormatted, category: displayId });
      if (tokenMetaData.value?.token?.symbol) {
        alertMessage = t('tokenItem.alerts.burnedTokens', { amount: amountBurnFormatted, symbol: tokenMetaData.value.token.symbol });
      }
      burnAmountFTs.value = "";
      displayBurnFungibles.value = false;
      await handleTransactionBroadcastSuccess(alertMessage, txId, t('tokenItem.success.burnSuccessful'));
    } catch (error) {
      displayAndLogError(error)
    } finally {
      activeAction.value = null;
    }
  }
</script>

<template>
  <div class="item">
    <fieldset style="position: relative;">
      <div class="tokenInfo">
        <TokenIcon
          class="tokenIcon"
          :token-id="tokenData.category"
          :icon-url="!settingsStore.disableTokenIcons ? store.tokenIconUrl(tokenData.category) : undefined"
          :size="48"
        />
        <div class="tokenBaseInfo">
          <div class="tokenBaseInfo1">
            <div v-if="tokenName" class="tokenTitle">{{ tokenName }}</div>
            <div style="word-break: break-all;">
              {{ t('tokenItem.tokenId') }}
              <button type="button" class="plain-button" @click="copyToClipboard(tokenData.category)">
                <span class="category">
                  {{ tokenIdDisplay }}
                </span>
                <img alt="" class="copyIcon" src="images/copyGrey.svg">
              </button>
            </div>
            <div v-if="heldIdentityLine">{{ heldIdentityLine }}</div>
            <div style="word-break: break-all;" class="hide"></div>
          </div>
          <div v-if="holding" class="tokenAmount">
            <div>{{ t('tokenItem.amount') }}
              {{ settingsStore.hideBalances ? hiddenAmount : formatTokenAmount(holding, tokenDecimals) }} {{ tokenMetaData?.token?.symbol }}
              <span v-if="holdingsFiatValue !== null && !settingsStore.hideBalances" style="font-size: smaller; color: grey; white-space: nowrap;">
                ≈ {{ formatFiatAmount(holdingsFiatValue, settingsStore.currency) }}
              </span>
            </div>
            <div v-if="heldBack && !settingsStore.hideBalances" style="color: grey;">{{ heldBackLine }}</div>
          </div>
        </div>
        <button
          v-if="settingsStore.showTokenVisibilityToggle" type="button" class="plain-button boxStarIcon"
          :aria-pressed="settingsStore.hiddenTokens.includes(tokenData.category)"
          :aria-label="t('tokenItem.visibility.hideToken')"
          :title="settingsStore.hiddenTokens.includes(tokenData.category) ? t('tokenItem.visibility.unhideToken') : t('tokenItem.visibility.hideToken')"
          @click="store.toggleHidden(tokenData.category)"
        >
          <img :src="settingsStore.hiddenTokens.includes(tokenData.category)
            ? (settingsStore.darkMode ? 'images/eye-off-outline-lightGrey.svg' : 'images/eye-off-outline.svg')
            : (settingsStore.darkMode ? 'images/eye-outline-lightGrey.svg' : 'images/eye-outline.svg')">
        </button>
        <button
          type="button" class="plain-button boxStarIcon"
          :aria-pressed="settingsStore.featuredTokens.includes(tokenData.category)"
          :aria-label="t('tokenItem.visibility.favoriteToken')"
          :title="settingsStore.featuredTokens.includes(tokenData.category) ? t('tokenItem.visibility.unfavoriteToken') : t('tokenItem.visibility.favoriteToken')"
          @click="toggleFavorite"
        >
          <img :class="{ 'star-pop': starAnimating }" @animationend="starAnimating = false" :src="settingsStore.featuredTokens.includes(tokenData.category) ? 'images/star-full.svg' :
            settingsStore.darkMode? 'images/star-empty-grey.svg' : 'images/star-empty.svg'">
        </button>
      </div>

      <div class="tokenActions">
        <div class="actionBar">
          <button type="button" class="plain-button" :aria-expanded="displaySendTokens" @click="displaySendTokens = !displaySendTokens" style="margin-left: 10px;">
            <img class="icon" :src="settingsStore.darkMode? 'images/sendLightGrey.svg' : 'images/send.svg'"> {{ t('tokenItem.actions.send') }} </button>
          <button type="button" class="plain-button" :aria-expanded="displayTokenInfo" @click="displayTokenInfo = !displayTokenInfo">
            <img class="icon" :src="settingsStore.darkMode? 'images/infoLightGrey.svg' : 'images/info.svg'"> {{ t('tokenItem.actions.info') }}
          </button>
          <button v-if="heldIdentityLine" type="button" class="plain-button" @click="store.changeView(19)" style="white-space: nowrap;">
            <img class="icon" :src="settingsStore.darkMode? 'images/publishLightGrey.svg' : 'images/publish.svg'"> {{ t('tokenItem.identity.manage') }}
          </button>
          <span v-if="settingsStore.showCauldronSwap && store.wallet.network == 'mainnet'" style="white-space: nowrap;">
            <a :href="`https://app.cauldron.quest/swap/${tokenData.category}`" target="_blank" style="color: var(--font-color);">
              <img class="icon" :src="settingsStore.darkMode? 'images/cauldronLightGrey.svg' : 'images/cauldron.svg'"> {{ t('tokenItem.actions.swap') }}
            </a>
          </span>
          <button v-if="settingsStore.tokenBurn && tokenData?.amount" type="button" class="plain-button" :aria-expanded="displayBurnFungibles" @click="displayBurnFungibles = !displayBurnFungibles" style="white-space: nowrap;">
            <img class="icon" :src="settingsStore.darkMode? 'images/fireLightGrey.svg' : 'images/fire.svg'">
            {{ t('tokenItem.actions.burnTokens') }}
          </button>
        </div>
        <tokenInfoPanel
          v-if="displayTokenInfo"
          :description="tokenMetaData?.description"
          :facts="tokenMetaData ? [
            { label: t('tokenItem.info.symbol'), value: tokenMetaData.token?.symbol ?? '' },
            { label: t('tokenItem.info.decimals'), value: String(tokenMetaData.token?.decimals ?? 0) },
          ].filter(fact => fact.value) : []"
          :more-sections="cauldronSection"
          :web-url="tokenMetaData?.uris?.web"
          :category="tokenData.category"
        />

        <div v-if="displaySendTokens" class="tokenAction">
          {{ t('tokenItem.sendTokens.title') }}
          <div v-if="tokenDecimals === undefined" style="color: red;">{{ t('tokenItem.errors.decimalsUnknown') }}</div>
          <div class="inputGroup">
            <div class="addressInputFtSend">
              <span style="width: 100%; position: relative;">
                <input v-model="destinationAddr" @input="parseAddrParams()" name="tokenAddress" autocomplete="off" autocapitalize="none" spellcheck="false" :placeholder="t('tokenItem.sendTokens.addressPlaceholder')">
              </span>
              <QrScanButton @click="showQrCodeDialog = true" />
            </div>
            <div class="sendTokenAmount">
              <span style="width: 100%; position: relative;">
                <input v-model="tokenSendAmount" inputmode="decimal" :placeholder="t('tokenItem.sendTokens.amountPlaceholder')" name="tokenAmountInput" autocomplete="off">
                <i class="input-icon" style="width: min-content; padding-right: 15px;">
                  {{ tokenMetaData?.token?.symbol ?? t('tokenItem.tokens') }}
                </i>
              </span>
              <button @click="maxTokenAmount(true)">{{ t('tokenItem.actions.max') }}</button>
            </div>
          </div>
          <OwnAddressNote :address="destinationAddr" />
          <!-- the value sits beside the button, under the amount it is the value of, so the button stays where it is -->
          <div class="sendTokenRow">
            <input @click="sendTokens()" type="button" class="primaryButton" :value="activeAction === 'sending' ? t('tokenItem.sendTokens.sendingButton') : t('tokenItem.sendTokens.sendButton')" :disabled="activeAction !== null">
            <TokenFiatValue :category="tokenData.category" :typed-amount="tokenSendAmount" class="sendTokenRowValue" />
          </div>
        </div>
        <div v-if="displayBurnFungibles" class="tokenAction">
          <div>{{ t('tokenItem.burn.description') }}</div>
          <div v-if="tokenDecimals === undefined" style="color: red;">{{ t('tokenItem.errors.decimalsUnknown') }}</div>
          <div style="display: flex">
            <span style="width: 50%; position: relative; display: flex;">
              <input v-model="burnAmountFTs" inputmode="decimal" :placeholder="t('tokenItem.sendTokens.amountTokensPlaceholder')" name="tokenAmountInput" autocomplete="off">
              <i class="input-icon" style="width: min-content; padding-right: 15px;">
                {{ tokenMetaData?.token?.symbol ?? t('tokenItem.tokens') }}
              </i>
            </span>
            <button @click="maxTokenAmount(false)">{{ t('tokenItem.actions.max') }}</button>
          </div>
          <input @click="burnFungibles()" type="button" :value="activeAction === 'burning' ? t('tokenItem.burn.burningButton') : t('tokenItem.burn.burnButton')" class="button error" style="margin-top: 10px;" :disabled="activeAction !== null">
        </div>
      </div>
    </fieldset>
  </div>
  <div v-if="showQrCodeDialog">
    <QrCodeDialog @hide="() => showQrCodeDialog = false" @decode="qrDecode" :filter="qrFilter"/>
  </div>
</template>
