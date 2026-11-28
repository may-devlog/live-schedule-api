import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { authenticatedFetch, getApiUrl } from './api';

export type ApplePurchase = {
  id: string;
  originalTransactionId: string;
  productId: string;
  environment: string;
};

type PurchaseResult =
  | ({ state: 'purchased' } & ApplePurchase)
  | { state: 'pending' | 'cancelled' };

export const appleBilling = Platform.OS === 'ios' ? requireOptionalNativeModule<{
  displayPrice(productId: string): Promise<string | null>;
  purchase(productId: string, accountToken: string): Promise<PurchaseResult>;
  purchases(restore: boolean): Promise<ApplePurchase[]>;
  finish(transactionId: string): Promise<void>;
  addListener(event: 'transactionUpdated', listener: (purchase: ApplePurchase) => void): { remove(): void };
}>('GenBGTAppleBilling') : null;

export const appleSubscriptionManagementUrl = 'https://apps.apple.com/account/subscriptions';

async function billingRequest(path: string, body?: object) {
  const response = await authenticatedFetch(getApiUrl(path), {
    method: 'POST',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) {
    switch (data.error) {
      case 'already_premium':
        throw new Error('契約中または支払い確認中の購読があります。');
      case 'apple_purchase_account_mismatch':
        throw new Error('購入時に使ったGenBGTアカウントでログインしてください。');
      default:
        throw new Error('購入情報を確認できませんでした。時間をおいて「購入を復元」をお試しください。');
    }
  }
  return data;
}

export async function prepareApplePurchase(): Promise<{ productId: string; appAccountToken: string }> {
  return billingRequest('/billing/apple/prepare');
}

export async function syncApplePurchase(purchase: ApplePurchase) {
  await billingRequest('/billing/apple/sync', {
    originalTransactionId: purchase.originalTransactionId,
    environment: purchase.environment,
  });
  await appleBilling?.finish(purchase.id);
}
