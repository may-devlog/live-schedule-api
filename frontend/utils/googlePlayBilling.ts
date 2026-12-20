import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import { authenticatedFetch, getApiUrl } from './api';

export type GooglePlayOffer = {
  basePlanId: string;
  offerId: string | null;
  offerToken: string;
  pricingPhases: { formattedPrice: string; priceAmountMicros: number; billingPeriod: string; billingCycleCount: number; recurrenceMode: number }[];
};

export type GooglePlayPurchase = {
  purchaseToken: string;
  productIds: string[];
  purchaseState: number;
  attemptId?: string;
};

export const googlePlayBilling = Platform.OS === 'android'
  ? requireOptionalNativeModule<{
      offers(productId: string): Promise<GooglePlayOffer[]>;
      purchase(productId: string, offerToken: string, accountId: string, attemptId: string, email: string): Promise<void>;
      rememberUnlaunchedPurchase(email: string, attemptId: string): Promise<void>;
      unlaunchedPurchasesAfterRestart(email: string): Promise<string[]>;
      forgetUnlaunchedPurchase(email: string, attemptId: string): Promise<void>;
      purchases(): Promise<GooglePlayPurchase[]>;
      addListener(event: 'onPurchaseUpdate', listener: (update: {
        responseCode: number;
        purchases: GooglePlayPurchase[];
      }) => void): { remove(): void };
    }>('GenBGTGooglePlayBilling')
  : null;

const isMonthlyPrice = (phase: GooglePlayOffer['pricingPhases'][number]) =>
  phase.billingPeriod === 'P1M' && phase.recurrenceMode === 1 && phase.priceAmountMicros > 0;

// 通常の月額プランと、「1か月無料 → 同じ月額プラン」の特典を選び出す。
// 特典は、Google Playがこの利用者を対象と判断した場合だけ一覧に含まれる
export function selectGooglePlayOffers(offers: GooglePlayOffer[]) {
  const monthly = offers.filter(({ offerId, pricingPhases }) =>
    offerId === null && pricingPhases.length === 1 && isMonthlyPrice(pricingPhases[0]));
  if (monthly.length !== 1) return null;
  const trials = offers.filter(({ basePlanId, offerId, pricingPhases: [free, paid, ...rest] }) =>
    basePlanId === monthly[0].basePlanId && offerId !== null && rest.length === 0 &&
    free.priceAmountMicros === 0 && free.billingPeriod === 'P1M' && free.billingCycleCount === 1 &&
    paid !== undefined && isMonthlyPrice(paid));
  return { monthly: monthly[0], trial: trials.length === 1 ? trials[0] : null };
}

async function billingRequest<T>(path: string, body: object): Promise<T> {
  const response = await authenticatedFetch(getApiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    if (response.status === 409) throw new Error('購入手続き中、または既に購読中です。');
    throw new Error('Google Playの購入情報を確認できませんでした。時間をおいてお試しください。');
  }
  return response.json();
}

export function prepareGooglePlayPurchase() {
  return billingRequest<{ productId: string; accountId: string; attemptId: string; trialUsed: boolean }>('/billing/google-play/prepare', { reserved: true });
}

export function startGooglePlayPurchase(attemptId: string) {
  return billingRequest('/billing/google-play/start', { attemptId });
}

export function cancelGooglePlayPurchase(attemptId: string) {
  return billingRequest('/billing/google-play/cancel', { attemptId });
}

export function syncGooglePlayPurchase(purchase: GooglePlayPurchase) {
  return billingRequest<{ status: string }>('/billing/google-play/sync', {
    purchaseToken: purchase.purchaseToken,
  });
}

export const googlePlaySubscriptionsUrl = 'https://play.google.com/store/account/subscriptions?package=com.genbgt.app';
