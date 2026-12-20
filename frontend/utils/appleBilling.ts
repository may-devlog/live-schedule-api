import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { authenticatedFetch, getApiUrl } from './api';

export type ApplePurchase = {
  id: string;
  originalTransactionId: string;
  productId: string;
  environment: string;
};

export type ApplePrice = { displayPrice: string; currencyCode: string; trialAvailable?: boolean };

type PurchaseResult =
  | ({ state: 'purchased' } & ApplePurchase)
  | { state: 'pending' | 'cancelled' | 'not_started' };

export const appleBilling = Platform.OS === 'ios' ? requireOptionalNativeModule<{
  displayPrice(productId: string): Promise<ApplePrice | null>;
  appTransactionId(): Promise<string | null>;
  purchase(productId: string, accountToken: string, introOfferJws: string | null): Promise<PurchaseResult>;
  purchases(restore: boolean): Promise<ApplePurchase[]>;
  finish(transactionId: string): Promise<void>;
  addListener(event: 'transactionUpdated', listener: (purchase: ApplePurchase) => void): { remove(): void };
  addListener(event: 'storefrontUpdated', listener: (storefront: { countryCode: string }) => void): { remove(): void };
}>('GenBGTAppleBilling') : null;

export const appleSubscriptionManagementUrl = 'https://apps.apple.com/account/subscriptions';

export class ApplePurchaseNeedsSupport extends Error {}

async function billingRequest(path: string, body?: object) {
  const response = await authenticatedFetch(getApiUrl(path), {
    method: 'POST',
    ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    switch (data.error) {
      case 'already_premium':
        throw new Error('契約中または支払い確認中の購読があります。');
      case 'apple_trial_check_unavailable':
        throw new Error('無料トライアルの利用状況を確認できませんでした。iOSを最新にしてお試しいただくか、Webからご登録ください。');
      case 'trial_status_changed':
        throw new Error('無料トライアルの利用状況が変わりました。表示内容を確認して、もう一度お試しください。');
      case 'apple_purchase_start_unavailable':
        throw new Error('購入手続きを開始できませんでした。登録ボタンからもう一度お試しください。');
      case 'apple_purchase_cancel_unconfirmed':
        throw new ApplePurchaseNeedsSupport('以前のApple購入が完了していない可能性があるため、Webでの購入を一時停止しています。Appleの購入状況を確認し、Webでの登録を希望する場合はお問い合わせください。');
      case 'apple_purchase_support_review':
        throw new ApplePurchaseNeedsSupport('Appleの購入状況を確認中です。受付済みのお問い合わせをご確認ください。');
      case 'apple_purchase_pending':
        throw new Error('購入の承認待ちです。承認後にプレミアムが有効になります。');
      case 'purchase_in_progress':
        throw new Error('別の購入手続きが進行中です。承認待ちの購入を確認するか、時間をおいてお試しください。');
      case 'apple_purchase_account_mismatch':
        throw new Error('購入時に使ったGenBGTアカウントでログインしてください。');
      default:
        throw new Error('購入情報を確認できませんでした。時間をおいて「購入を復元」をお試しください。');
    }
  }
  return data;
}

// expectedTrialUsedは画面の案内の前提。サーバーと違えば、購入枠を解放してエラーになる
export async function prepareApplePurchase(expectedTrialUsed: boolean | null): Promise<{ productId: string; appAccountToken: string; launchId: string; introOfferJws: string | null }> {
  // トライアル利用済みのアカウントでは、Apple側の無料期間を適用しないための署名に使われる
  const appTransactionId = await appleBilling?.appTransactionId() ?? null;
  return billingRequest('/billing/apple/prepare', { appTransactionId, expectedTrialUsed });
}

export async function startApplePurchase(appAccountToken: string, newLaunchId: string) {
  const key = `apple-billing.launch.${appAccountToken}`;
  const savedLaunchId = await SecureStore.getItemAsync(key);
  const launchId = savedLaunchId ?? newLaunchId;
  if (!savedLaunchId) await SecureStore.setItemAsync(key, launchId);
  await billingRequest('/billing/apple/start', { appAccountToken, launchId });
  // Consume the identifier before opening StoreKit. A later launch must not
  // reuse it once StoreKit may have received the purchase request.
  await SecureStore.deleteItemAsync(key);
}

export async function cancelApplePurchase(appAccountToken: string) {
  await billingRequest('/billing/apple/cancel', { appAccountToken });
}

export async function markApplePurchasePending(appAccountToken: string) {
  await billingRequest('/billing/apple/pending', { appAccountToken });
}

export async function syncApplePurchase(purchase: ApplePurchase) {
  await billingRequest('/billing/apple/sync', {
    originalTransactionId: purchase.originalTransactionId,
    environment: purchase.environment,
  });
  await appleBilling?.finish(purchase.id);
}
