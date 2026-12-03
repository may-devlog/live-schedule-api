import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import { authenticatedFetch, getApiUrl } from './api';

export type GooglePlayOffer = {
  basePlanId: string;
  offerId: string | null;
  offerToken: string;
  pricingPhases: { formattedPrice: string; billingPeriod: string; recurrenceMode: number }[];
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
  return billingRequest<{ productId: string; accountId: string; attemptId: string }>('/billing/google-play/prepare', { reserved: true });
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
