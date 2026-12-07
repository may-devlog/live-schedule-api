import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Image, Linking, Modal, Platform, ScrollView, StyleSheet, Switch, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { openBrowserAsync } from 'expo-web-browser';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../contexts/AuthContext';
import { useTheme, type SchemeKey, type ThemeColors } from '../contexts/ThemeContext';
import { authenticatedFetch, getApiUrl } from '../utils/api';
import { ApplePurchaseNeedsSupport, appleBilling, appleSubscriptionManagementUrl, cancelApplePurchase, markApplePurchasePending, prepareApplePurchase, startApplePurchase, syncApplePurchase, type ApplePrice } from '../utils/appleBilling';
import { cancelGooglePlayPurchase, googlePlayBilling, startGooglePlayPurchase, googlePlaySubscriptionsUrl, prepareGooglePlayPurchase, syncGooglePlayPurchase, type GooglePlayOffer } from '../utils/googlePlayBilling';

type AccountMenuProps = {
  visible: boolean;
  onClose: () => void;
  avatarDataUrl: string | null;
  onAvatarChange: (value: string | null) => void;
  displayName: string | null;
  onDisplayNameChange: (value: string | null) => void;
};

export function AccountMenu({ visible, onClose, avatarDataUrl, onAvatarChange, displayName, onDisplayNameChange }: AccountMenuProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { email, logout, changeEmail } = useAuth();
  const { colors, scheme } = useTheme();
  const styles = getStyles(colors, scheme);
  const [sharingEnabled, setSharingEnabled] = useState(false);
  const [travelSharingEnabled, setTravelSharingEnabled] = useState(false);
  const [shareId, setShareId] = useState<string | null>();
  const [sharingUrl, setSharingUrl] = useState<string | null>(null);
  const [avatarLoading, setAvatarLoading] = useState(false);
  const [dialog, setDialog] = useState<'name' | 'email' | 'shareId' | null>(null);
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newShareId, setNewShareId] = useState('');
  const [saving, setSaving] = useState(false);
  const [plan, setPlan] = useState<'free' | 'premium'>('free');
  const [isPaidEffective, setIsPaidEffective] = useState(false);
  const [trialUsed, setTrialUsed] = useState(false);
  const [trialStartedAt, setTrialStartedAt] = useState<string | null>(null);
  const [trialStarting, setTrialStarting] = useState(false);
  const [subscriptionInProgress, setSubscriptionInProgress] = useState(false);
  const [hasAppleSubscription, setHasAppleSubscription] = useState(false);
  const [appleProductId, setAppleProductId] = useState<string | null>(null);
  const [applePrice, setApplePrice] = useState<ApplePrice | null | undefined>(undefined);
  const [applePriceRevision, setApplePriceRevision] = useState(0);
  const [appleBusy, setAppleBusy] = useState(false);
  const applePurchaseInFlight = useRef(false);
  const [googleProductId, setGoogleProductId] = useState<string | null>(null);
  const [hasGoogleSubscription, setHasGoogleSubscription] = useState(false);
  const [googleOffer, setGoogleOffer] = useState<GooglePlayOffer | null>(null);
  const [googleBusy, setGoogleBusy] = useState(false);
  const googlePurchaseInFlight = useRef(false);
  const [googleUnresolvedAttempt, setGoogleUnresolvedAttempt] = useState<string | null>(null);
  const googlePurchaseAttempt = useRef<string | null>(null);
  const [hasStripeSubscription, setHasStripeSubscription] = useState(false);
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [portalLoading, setPortalLoading] = useState(false);
  const [urlCopied, setUrlCopied] = useState(false);

  const fetchSharing = useCallback(async () => {
    const response = await authenticatedFetch(getApiUrl('/auth/sharing-status'));
    if (!response.ok) return;
    const data = await response.json();
    setSharingEnabled(Boolean(data.sharing_enabled));
    setTravelSharingEnabled(Boolean(data.travel_sharing_enabled));
    setShareId(data.share_id ?? null);
    setSharingUrl(data.sharing_url ?? null);
  }, []);

  const fetchPlanStatus = useCallback(async () => {
    const response = await authenticatedFetch(getApiUrl('/auth/plan-status'));
    if (!response.ok) return;
    const data = await response.json();
    setPlan(data.plan === 'premium' ? 'premium' : 'free');
    setIsPaidEffective(Boolean(data.is_paid_effective));
    setTrialUsed(Boolean(data.trial_used));
    setTrialStartedAt(data.trial_started_at ?? null);
    setSubscriptionInProgress(Boolean(data.subscription_in_progress));
    setHasAppleSubscription(Boolean(data.has_apple_subscription));
    setAppleProductId(data.apple_product_id ?? null);
    setGoogleProductId(data.google_play_product_id ?? null);
    setGoogleUnresolvedAttempt(data.google_play_unresolved_attempt ?? null);
    setHasGoogleSubscription(Boolean(data.has_google_play_subscription));
    setHasStripeSubscription(Boolean(data.has_stripe_subscription));
  }, []);

  // トライアル終了日（開始日+1ヶ月）。バックエンドのhas_paid_access()と同じ「開始日から1ヶ月」ルールを表示用に計算する
  const trialEndsAtLabel = (() => {
    if (!trialStartedAt) return null;
    const endsAt = new Date(trialStartedAt);
    endsAt.setMonth(endsAt.getMonth() + 1);
    return `${endsAt.getFullYear()}年${endsAt.getMonth() + 1}月${endsAt.getDate()}日`;
  })();

  useEffect(() => {
    if (visible) {
      fetchSharing().catch(() => undefined);
      fetchPlanStatus().catch(() => undefined);
      const appState = AppState.addEventListener('change', state => {
        if (state === 'active') fetchPlanStatus().catch(() => undefined);
      });
      return () => appState.remove();
    }
  }, [visible, fetchSharing, fetchPlanStatus]);

  // Alert.alertはWeb版react-native-webでは何も表示しないため、ボタン無しの通知は
  // Web/ネイティブで出し分ける（確認ダイアログ側は既にwindow.confirmで個別対応済み）
  const showAlert = (title: string, message?: string) => {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.alert(message ? `${title}\n\n${message}` : title);
    } else {
      Alert.alert(title, message);
    }
  };

  useEffect(() => {
    const billing = appleBilling;
    if (!visible || !billing || !appleProductId) return;
    let active = true;
    let request = 0;
    const refreshPrice = () => {
      const current = ++request;
      setApplePrice(undefined);
      billing.displayPrice(appleProductId).then(price => {
        if (active && current === request) setApplePrice(price);
      }).catch(() => {
        if (active && current === request) setApplePrice(null);
      });
    };
    const storefront = billing.addListener('storefrontUpdated', refreshPrice);
    const appState = AppState.addEventListener('change', state => {
      if (state === 'active') refreshPrice();
    });
    refreshPrice();
    return () => {
      active = false;
      storefront.remove();
      appState.remove();
    };
  }, [visible, appleProductId, applePriceRevision]);

  useEffect(() => {
    const billing = googlePlayBilling;
    if (!visible || !billing || !googleProductId) return;
    let active = true;
    setGoogleOffer(null);
    billing.offers(googleProductId).then(offers => {
      const monthlyPlans = offers.filter(offer =>
        offer.offerId === null && offer.pricingPhases.length === 1 &&
        offer.pricingPhases[0].billingPeriod === 'P1M' &&
        offer.pricingPhases[0].recurrenceMode === 1);
      if (active && monthlyPlans.length === 1) setGoogleOffer(monthlyPlans[0]);
    }).catch(() => {});
    return () => { active = false; };
  }, [visible, googleProductId]);

  useEffect(() => {
    const billing = googlePlayBilling;
    if (!billing || !googleProductId) return;
    let active = true;
    const updates = billing.addListener('onPurchaseUpdate', ({ responseCode, purchases }) => {
      const attemptId = googlePurchaseAttempt.current;
      if (!googlePurchaseInFlight.current || !attemptId) return;
      const purchase = purchases.find(item =>
        item.attemptId === attemptId && item.productIds.includes(googleProductId));
      if (responseCode === 0 && purchases.length > 0 && !purchase) return;
      const finish = () => {
        googlePurchaseInFlight.current = false;
        googlePurchaseAttempt.current = null;
        if (active) setGoogleBusy(false);
      };
      if (responseCode === 0 && purchase) {
        syncGooglePlayPurchase(purchase).then(async ({ status }) => {
          if (email) await billing.forgetUnlaunchedPurchase(email, attemptId);
          if (!active) return;
          await fetchPlanStatus();
          if (status === 'pending') Alert.alert('購入の承認待ちです');
        }).catch((error: Error) => {
          if (active) Alert.alert('Google Playの購入手続き', error.message);
        }).finally(finish);
      } else if (responseCode === 1) {
        cancelGooglePlayPurchase(attemptId)
          .then(async () => {
            if (email) await billing.forgetUnlaunchedPurchase(email, attemptId);
            if (active) await fetchPlanStatus();
          })
          .catch(() => {
            if (active) Alert.alert('購入のキャンセルを確認できませんでした', '時間をおいて再度お試しください。');
          })
          .finally(finish);
      } else {
        finish();
        void fetchPlanStatus().catch(() => {});
        Alert.alert('購入を確認できませんでした', '購入を復元して状態を確認してください。');
      }
    });
    return () => {
      active = false;
      googlePurchaseInFlight.current = false;
      googlePurchaseAttempt.current = null;
      setGoogleBusy(false);
      updates.remove();
    };
  }, [email, googleProductId, fetchPlanStatus]);

  const runGooglePurchase = async (restore: boolean) => {
    if (!googlePlayBilling || !googleProductId || googleBusy || googlePurchaseInFlight.current) return;
    setGoogleBusy(true);
    try {
      if (restore) {
        const purchases = (await googlePlayBilling.purchases()).filter(item => item.productIds.includes(googleProductId));
        if (purchases.length === 0) {
          await fetchPlanStatus();
          showAlert('復元できる購入がありません', '購入状況を確認できない場合は、アカウントメニューから運営に確認を依頼してください。');
          return;
        }
        for (const purchase of purchases) {
          await syncGooglePlayPurchase(purchase);
          if (email && purchase.attemptId) await googlePlayBilling.forgetUnlaunchedPurchase(email, purchase.attemptId);
        }
        await fetchPlanStatus();
        showAlert('Google Playの購入情報を確認しました');
      } else if (googleOffer && email) {
        googlePurchaseInFlight.current = true;
        const { productId, accountId, attemptId } = await prepareGooglePlayPurchase();
        try {
          await googlePlayBilling.rememberUnlaunchedPurchase(email, attemptId);
          await startGooglePlayPurchase(attemptId);
          googlePurchaseAttempt.current = attemptId;
          await googlePlayBilling.purchase(productId, googleOffer.offerToken, accountId, attemptId, email);
        } catch (error) {
          // No billing UI was opened when start or the native launch rejects.
          await cancelGooglePlayPurchase(attemptId)
            .then(() => googlePlayBilling?.forgetUnlaunchedPurchase(email, attemptId))
            .catch(() => {});
          throw error;
        }
      }
    } catch (error) {
      googlePurchaseInFlight.current = false;
      googlePurchaseAttempt.current = null;
      void fetchPlanStatus().catch(() => {});
      showAlert('Google Playの購入手続き', error instanceof Error ? error.message : undefined);
    } finally {
      if (!googlePurchaseInFlight.current) setGoogleBusy(false);
    }
  };

  const runApplePurchase = async (restore: boolean) => {
    if (!appleBilling || !appleProductId || applePurchaseInFlight.current) return;
    applePurchaseInFlight.current = true;
    setAppleBusy(true);
    try {
      if (restore) {
        const purchases = (await appleBilling.purchases(true)).filter(purchase => purchase.productId === appleProductId);
        if (purchases.length === 0) {
          showAlert('復元できる購入がありません');
          return;
        }
        const uniquePurchases = new Map(purchases.map(item => [item.id, item]));
        const results = await Promise.allSettled(Array.from(uniquePurchases.values(), syncApplePurchase));
        if (results.some(result => result.status === 'fulfilled')) {
          await fetchPlanStatus();
          showAlert('Appleの購入情報を確認しました');
        } else {
          const first = results[0];
          throw first.status === 'rejected' ? first.reason : new Error('購入情報を復元できませんでした。');
        }
      } else {
        const { productId, appAccountToken, launchId } = await prepareApplePurchase();
        await startApplePurchase(appAccountToken, launchId);
        const purchase = await appleBilling.purchase(productId, appAccountToken);
        if (purchase.state === 'cancelled' || purchase.state === 'not_started') {
          await cancelApplePurchase(appAccountToken);
          if (purchase.state === 'not_started') showAlert('購入を開始できませんでした。時間をおいてお試しください。');
        } else if (purchase.state === 'pending') {
          await markApplePurchasePending(appAccountToken);
          showAlert('購入の承認待ちです', '承認後にプレミアムが有効になります。');
        } else if (purchase.state === 'purchased') {
          await syncApplePurchase(purchase);
          await fetchPlanStatus();
          showAlert('プレミアムプランに登録しました');
        }
      }
    } catch (error) {
      if (error instanceof ApplePurchaseNeedsSupport) {
        Alert.alert('Appleの購入状況を確認してください', error.message, [
          { text: '閉じる', style: 'cancel' },
          { text: 'お問い合わせ', onPress: () => { onClose(); router.push('/contact'); } },
        ]);
      } else {
        showAlert('Appleの購入手続き', error instanceof Error ? error.message : '購入手続きを完了できませんでした。');
      }
    } finally {
      applePurchaseInFlight.current = false;
      setAppleBusy(false);
      setApplePriceRevision(revision => revision + 1);
    }
  };

  const openAppleSubscriptions = () => {
    Linking.openURL(appleSubscriptionManagementUrl).catch(() => showAlert('Appleの購読管理を開けませんでした'));
  };

  const startTrial = async () => {
    try {
      setTrialStarting(true);
      const response = await authenticatedFetch(getApiUrl('/auth/start-trial'), { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error === 'trial_already_used' ? 'お試し期間は既にご利用済みです' : '無料トライアルの開始に失敗しました');
      await fetchPlanStatus();
      showAlert('無料トライアルを開始しました', '1ヶ月間、プレミアム機能をお使いいただけます。');
    } catch (error: any) {
      showAlert('エラー', error.message);
    } finally {
      setTrialStarting(false);
    }
  };

  // トライアルは1アカウント1回しか使えないため、誤タップで消費しないよう確認を挟む
  const confirmStartTrial = () => {
    const message = '1ヶ月無料トライアルを開始しますか？トライアルは1アカウントにつき1回のみ利用できます。';
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      if (window.confirm(message)) startTrial();
    } else {
      Alert.alert('無料トライアルを開始しますか？', 'トライアルは1アカウントにつき1回のみ利用できます。', [
        { text: 'キャンセル', style: 'cancel' },
        { text: '開始する', onPress: startTrial },
      ]);
    }
  };

  // Stripe CheckoutやBilling PortalのURLを開く。Webは同一タブで遷移し、
  // ネイティブはアプリ内ブラウザで開いて戻ってきたタイミングでプラン状況を再取得する
  const openBillingUrl = async (url: string) => {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined') window.location.href = url;
      return;
    }
    await openBrowserAsync(url);
    await fetchPlanStatus().catch(() => undefined);
  };

  const startCheckout = async () => {
    try {
      setCheckoutLoading(true);
      const response = await authenticatedFetch(getApiUrl('/billing/create-checkout-session'), { method: 'POST' });
      const data = await response.json();
      if (!response.ok) {
        if (data.error === 'already_premium') throw new Error('契約中または支払い確認中の購読があります');
        if (data.error === 'apple_purchase_support_review') throw new Error('Appleの購入状況を確認中です。受付済みのお問い合わせをご確認ください。');
        if (data.error === 'purchase_in_progress') throw new Error('別の購入手続きが進行中です。Stripeの購入画面が開いていれば、そちらから続けてください。');
        throw new Error('決済ページの作成に失敗しました');
      }
      await openBillingUrl(data.url);
    } catch (error: any) {
      showAlert('エラー', error.message);
    } finally {
      setCheckoutLoading(false);
    }
  };

  const openBillingPortal = async () => {
    try {
      setPortalLoading(true);
      const response = await authenticatedFetch(getApiUrl('/billing/create-portal-session'), { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error === 'no_stripe_customer' ? 'お支払い履歴が見つかりませんでした' : 'お支払い設定ページの作成に失敗しました');
      await openBillingUrl(data.url);
    } catch (error: any) {
      showAlert('エラー', error.message);
    } finally {
      setPortalLoading(false);
    }
  };

  const copySharingUrl = async () => {
    if (!sharingUrl) return;
    await Clipboard.setStringAsync(sharingUrl);
    setUrlCopied(true);
    setTimeout(() => setUrlCopied(false), 1500);
  };

  const saveAvatar = async (value: string | null) => {
    const response = await authenticatedFetch(getApiUrl('/auth/profile-avatar'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ avatar_data_url: value }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'プロフィール画像の更新に失敗しました');
    onAvatarChange(data.avatar_data_url ?? null);
  };

  const pickAvatar = async () => {
    try {
      setAvatarLoading(true);
      const ImagePicker = await import('expo-image-picker');
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.55, base64: true });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset.base64) throw new Error('画像を読み込めませんでした');
      const mime = asset.mimeType === 'image/png' || asset.mimeType === 'image/webp' ? asset.mimeType : 'image/jpeg';
      const value = `data:${mime};base64,${asset.base64}`;
      if (value.length > 2_100_000) throw new Error('画像サイズは1.5MB以下にしてください');
      await saveAvatar(value);
    } catch (error: any) {
      showAlert('エラー', error.message || 'プロフィール画像の更新に失敗しました');
    } finally {
      setAvatarLoading(false);
    }
  };

  const shareIdRequired = '共有化するには、アカウントメニューの「ユーザーID変更」でユーザーIDを設定してください。';

  const confirmSharing = (enabled: boolean) => {
    if (enabled && shareId === null) {
      showAlert('ユーザーIDを設定してください', shareIdRequired);
      return;
    }
    if (!enabled || Platform.OS === 'web') {
      void toggleSharing(enabled);
      return;
    }
    // iOS版（ビルド12）は審査メモと合わせ、アプリ内にないユーザー検索・通報には触れない文言にしている
    Alert.alert(
      '公開共有のルール',
      Platform.OS === 'ios'
        ? '共有を有効にすると、共有URLを知る人が共有情報を閲覧できます。嫌がらせ、差別、性的・暴力的な内容、他人の個人情報の無断公開は禁止です。違反があった場合、運営が公開を停止することがあります。'
        : '共有を有効にすると、共有URLを知る人やユーザーIDで検索した人が共有情報を閲覧できます。嫌がらせ、差別、性的・暴力的な内容、他人の個人情報の無断公開は禁止です。違反は通報でき、運営が公開を停止する場合があります。',
      [
        { text: 'キャンセル', style: 'cancel' },
        { text: '利用規約', onPress: () => { onClose(); router.push('/terms'); } },
        { text: '同意して公開', onPress: () => { void toggleSharing(true); } },
      ],
    );
  };

  const toggleSharing = async (enabled: boolean) => {
    const previousTravelSharingEnabled = travelSharingEnabled;
    setSharingEnabled(enabled);
    if (!enabled) setTravelSharingEnabled(false);
    try {
      const response = await authenticatedFetch(getApiUrl('/auth/toggle-sharing'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        if (enabled && response.status === 400 && data.error === 'ユーザーIDが設定されていません。まずユーザーIDを設定してください') {
          throw new Error(shareIdRequired);
        }
        throw new Error(data.error === 'premium_required' ? '共有化はプレミアムプラン限定の機能です。無料トライアルをお試しください。' : '共有設定の更新に失敗しました');
      }
      await fetchSharing();
    } catch (error: any) {
      setSharingEnabled(!enabled);
      setTravelSharingEnabled(previousTravelSharingEnabled);
      showAlert('エラー', error.message);
    }
  };

  const toggleTravelSharing = async (enabled: boolean) => {
    setTravelSharingEnabled(enabled);
    try {
      const response = await authenticatedFetch(getApiUrl('/auth/toggle-travel-sharing'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
      });
      if (!response.ok) throw new Error('交通・宿泊の共有設定の更新に失敗しました');
      await fetchSharing();
    } catch (error: any) {
      setTravelSharingEnabled(!enabled);
      showAlert('エラー', error.message);
    }
  };

  const submitEmail = async () => {
    if (!newEmail.includes('@')) return showAlert('エラー', '有効なメールアドレスを入力してください');
    try {
      setSaving(true);
      await changeEmail(newEmail.trim());
      setDialog(null);
      setNewEmail('');
      showAlert('確認メールを送信しました', 'メール内のリンクから変更を完了してください。');
    } catch (error: any) {
      showAlert('エラー', error.message || 'メールアドレスの変更に失敗しました');
    } finally { setSaving(false); }
  };

  const submitDisplayName = async () => {
    const value = newDisplayName.trim();
    if ([...value].length > 50) return showAlert('エラー', '名前は50文字以内で入力してください');
    try {
      setSaving(true);
      const response = await authenticatedFetch(getApiUrl('/auth/profile'), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ display_name: value || null }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '名前の更新に失敗しました');
      onDisplayNameChange(data.display_name ?? null);
      setDialog(null);
      setNewDisplayName('');
    } catch (error: any) {
      showAlert('エラー', error.message);
    } finally { setSaving(false); }
  };

  const submitShareId = async () => {
    const value = newShareId.trim();
    if (!/^[a-zA-Z0-9_-]{3,20}$/.test(value)) return showAlert('エラー', '3〜20文字の英数字・ハイフン・アンダースコアで入力してください');
    try {
      setSaving(true);
      const response = await authenticatedFetch(getApiUrl('/auth/change-share-id'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ share_id: value }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'ユーザーIDの変更に失敗しました');
      setShareId(data.share_id);
      setDialog(null);
      setNewShareId('');
      await fetchSharing();
    } catch (error: any) {
      showAlert('エラー', error.message);
    } finally { setSaving(false); }
  };

  const confirmLogout = () => {
    const perform = async () => { onClose(); await logout(); router.replace('/login'); };
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      if (window.confirm('ログアウトしますか？')) perform();
    } else Alert.alert('ログアウト', 'ログアウトしますか？', [{ text: 'キャンセル' }, { text: 'ログアウト', style: 'destructive', onPress: perform }]);
  };

  const openPremiumGuide = () => {
    onClose();
    router.push({ pathname: '/guide', params: { section: 'premium' } });
  };

  const premiumGuideLink = (
    <TouchableOpacity style={styles.premiumDetailsLink} onPress={openPremiumGuide}>
      <Text style={styles.manageBillingButtonText}>プレミアムの機能を見る</Text>
    </TouchableOpacity>
  );

  const renderPremiumOffer = (price: string | null, onRegister: () => void, busy: boolean) => (
    <>
      <Text style={styles.trialDescription}>1か月ごとに自動更新されます。</Text>
      {premiumGuideLink}
      <TouchableOpacity style={styles.upgradeButton} onPress={onRegister} disabled={busy}>
        {busy ? <ActivityIndicator color={colors.accentContrastText} /> : <Text style={styles.upgradeButtonText}>{price ? `月額 ${price} で登録する` : 'Appleで月額料金を確認する'}</Text>}
      </TouchableOpacity>
    </>
  );

  const menuItem = (icon: keyof typeof Ionicons.glyphMap, label: string, onPress: () => void) => (
    <TouchableOpacity style={styles.menuItem} onPress={onPress}>
      <View style={styles.iconBox}><Ionicons name={icon} size={19} color={colors.accentDark} /></View>
      <Text style={styles.menuLabel}>{label}</Text>
      <Ionicons name="chevron-forward" size={18} color={colors.muted} />
    </TouchableOpacity>
  );

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableOpacity style={StyleSheet.absoluteFill} onPress={onClose} activeOpacity={1} />
        <View style={[styles.panel, { paddingTop: styles.panel.paddingTop + insets.top }]}>
          <View style={styles.panelHeader}>
            <View><Text style={styles.eyebrow}>ACCOUNT</Text><Text style={styles.title}>アカウントメニュー</Text></View>
            <TouchableOpacity style={styles.closeButton} onPress={onClose}><Ionicons name="close" size={23} color={colors.ink} /></TouchableOpacity>
          </View>
          <ScrollView style={styles.menuScroll} contentContainerStyle={{ paddingBottom: insets.bottom }}>
            <View style={styles.profileCard}>
              <View style={styles.avatar}>{avatarDataUrl ? <Image source={{ uri: avatarDataUrl }} style={styles.avatarImage} /> : <Ionicons name="person-outline" size={31} color={colors.accent} />}</View>
              <View style={styles.profileCopy}><Text style={styles.profileName}>{displayName || shareId || email?.split('@')[0] || 'ユーザー'}</Text><Text style={styles.email}>{email}</Text></View>
              <TouchableOpacity style={styles.avatarButton} onPress={pickAvatar} disabled={avatarLoading}>{avatarLoading ? <ActivityIndicator color={colors.accent} /> : <Text style={styles.avatarButtonText}>画像を変更</Text>}</TouchableOpacity>
            </View>
            {avatarDataUrl && <TouchableOpacity onPress={() => saveAvatar(null)}><Text style={styles.removeAvatar}>プロフィール画像を削除</Text></TouchableOpacity>}
            <View style={styles.menuGroup}>
              {menuItem('person-outline', '名前変更', () => { setNewDisplayName(displayName || ''); setDialog('name'); })}
              {menuItem('mail-outline', 'メールアドレス変更', () => setDialog('email'))}
              {menuItem('at-outline', 'ユーザーID変更', () => setDialog('shareId'))}
              {menuItem('notifications-outline', '通知設定', () => { onClose(); router.push('/settings/notifications'); })}
              {menuItem('color-palette-outline', '外観', () => { onClose(); router.push('/settings/appearance'); })}
              {isPaidEffective && (
                <>
                  <View style={[styles.menuItem, styles.shareMenuItem]}>
                    <View style={styles.iconBox}><Ionicons name="share-social-outline" size={19} color={colors.accentDark} /></View>
                    <View style={styles.shareCopy}>
                      <Text style={styles.menuLabel}>共有化</Text>
                      {sharingUrl && sharingEnabled && (
                        <View style={styles.shareUrlRow}>
                          <Text numberOfLines={1} style={styles.shareUrl}>{sharingUrl}</Text>
                          <TouchableOpacity onPress={copySharingUrl} hitSlop={8}>
                            <Ionicons name={urlCopied ? 'checkmark' : 'copy-outline'} size={14} color={urlCopied ? '#16A34A' : colors.accentDark} />
                          </TouchableOpacity>
                        </View>
                      )}
                      <View style={styles.travelShareRow}>
                        <Text style={[styles.travelShareLabel, !sharingEnabled && styles.travelShareLabelDisabled]}>交通・宿泊を共有化</Text>
                      </View>
                    </View>
                    <View style={styles.shareToggles}>
                      <Switch value={sharingEnabled} onValueChange={confirmSharing} trackColor={{ false: colors.border, true: colors.accent }} thumbColor={sharingEnabled ? colors.accentContrastText : '#FFFFFF'} />
                      <Switch
                        value={sharingEnabled && travelSharingEnabled}
                        onValueChange={toggleTravelSharing}
                        disabled={!sharingEnabled}
                        trackColor={{ false: colors.border, true: colors.accent }}
                        thumbColor={sharingEnabled && travelSharingEnabled ? colors.accentContrastText : '#FFFFFF'}
                        style={styles.travelShareSwitch}
                      />
                    </View>
                  </View>
                  {menuItem('shield-checkmark-outline', '出発地・到着地マスク設定', () => { onClose(); router.push('/settings/masked-locations'); })}
                </>
              )}
            </View>
            {Platform.OS === 'web' && (plan === 'premium' ? (
              <View style={styles.planCard}>
                <Ionicons name="star" size={16} color={colors.accentDark} />
                <Text style={styles.planCardText}>プレミアムプランをご利用中です</Text>
              </View>
            ) : isPaidEffective ? (
              <View style={styles.planCard}>
                <Ionicons name="time-outline" size={16} color={colors.accentDark} />
                <Text style={styles.planCardText}>無料トライアル中です（プレミアム機能を利用できます）{trialEndsAtLabel ? `\n${trialEndsAtLabel}まで` : ''}</Text>
              </View>
            ) : Platform.OS === 'web' && trialUsed ? (
              <View style={styles.planCard}>
                <Ionicons name="information-circle-outline" size={16} color={colors.muted} />
                <Text style={styles.planCardText}>無料トライアルは利用済みです</Text>
              </View>
            ) : (
              <View style={styles.trialCard}>
                <Text style={styles.trialTitle}>1ヶ月無料トライアル</Text>
                <Text style={styles.trialDescription}>プレミアム機能を1ヶ月間お試しいただけます。</Text>
                {premiumGuideLink}
                <TouchableOpacity style={styles.trialButton} onPress={confirmStartTrial} disabled={trialStarting}>
                  {trialStarting ? <ActivityIndicator color={colors.accentContrastText} /> : <Text style={styles.trialButtonText}>無料トライアルを始める</Text>}
                </TouchableOpacity>
              </View>
            ))}
            {Platform.OS === 'web' && (plan === 'premium' && hasStripeSubscription ? (
              <TouchableOpacity style={styles.manageBillingButton} onPress={openBillingPortal} disabled={portalLoading}>
                {portalLoading ? <ActivityIndicator color={colors.accentDark} /> : <Text style={styles.manageBillingButtonText}>お支払い方法の確認・解約</Text>}
              </TouchableOpacity>
            ) : plan === 'premium' || subscriptionInProgress || isPaidEffective || !trialUsed ? null : (
              <View style={styles.trialCard}>
                <Text style={styles.trialTitle}>GenBGT プレミアム</Text>
                {renderPremiumOffer('¥400', startCheckout, checkoutLoading)}
              </View>
            ))}
            {googlePlayBilling && googleProductId && (
              <View style={styles.trialCard}>
                <Text style={styles.trialTitle}>GenBGT プレミアム</Text>
                {plan !== 'premium' && !subscriptionInProgress && !googleUnresolvedAttempt && (googleOffer
                  ? renderPremiumOffer(googleOffer.pricingPhases[0].formattedPrice, () => runGooglePurchase(false), googleBusy)
                  : <Text style={styles.trialDescription}>Google Playから月額料金を取得できません。</Text>)}
                <TouchableOpacity style={styles.manageBillingButton} onPress={() => runGooglePurchase(true)} disabled={googleBusy}>
                  <Text style={styles.manageBillingButtonText}>Google Playの購入を復元</Text>
                </TouchableOpacity>
              </View>
            )}
            {googleUnresolvedAttempt && !googleBusy && (
              <View style={styles.trialCard}>
                <Text style={styles.trialDescription}>Google Playの購入状況を確認できません。購入を復元しても解消しない場合は、運営に確認を依頼してください。</Text>
                <TouchableOpacity style={styles.manageBillingButton} onPress={() => {
                  onClose();
                  router.push({ pathname: '/contact', params: { googlePlayAttempt: googleUnresolvedAttempt } });
                }}>
                  <Text style={styles.manageBillingButtonText}>購入状況の確認を依頼する</Text>
                </TouchableOpacity>
              </View>
            )}
            {hasGoogleSubscription && (
              <TouchableOpacity style={styles.manageBillingButton} onPress={() => {
                Linking.openURL(googlePlaySubscriptionsUrl).catch(() => showAlert('Google Playの定期購入を開けませんでした'));
              }}>
                <Text style={styles.manageBillingButtonText}>Google Playの定期購入を管理する</Text>
              </TouchableOpacity>
            )}
            {appleBilling && appleProductId && (
              <View style={styles.trialCard}>
                <Text style={styles.trialTitle}>{plan === 'premium' ? 'プレミアムプランをご利用中です' : 'GenBGT プレミアム'}</Text>
                {plan !== 'premium' && !subscriptionInProgress && applePrice && (
                  <>
                    {/* 購入前に価格を必ず表示する（App Store Reviewガイドライン3.1.2）。
                        StoreKitのdisplayPriceは利用者のストアフロントの通貨で整形済みのため、通貨で絞り込まずそのまま表示する */}
                    {renderPremiumOffer(applePrice.displayPrice || null, () => runApplePurchase(false), appleBusy)}
                    <View style={styles.appleLegalLinks}>
                      <TouchableOpacity onPress={() => {
                        Linking.openURL('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')
                          .catch(() => showAlert('利用規約を開けませんでした'));
                      }}>
                        <Text style={styles.manageBillingButtonText}>Appleの標準利用規約（EULA）</Text>
                      </TouchableOpacity>
                      <TouchableOpacity onPress={() => { onClose(); router.push('/privacy'); }}>
                        <Text style={styles.manageBillingButtonText}>プライバシーポリシー</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                )}
                {plan !== 'premium' && !subscriptionInProgress && applePrice === null && (
                  <Text style={styles.trialDescription}>現在、商品の価格を取得できません。時間をおいてお試しください。</Text>
                )}
                <TouchableOpacity style={styles.manageBillingButton} onPress={() => runApplePurchase(true)} disabled={appleBusy}>
                  {appleBusy ? <ActivityIndicator color={colors.accentDark} /> : <Text style={styles.manageBillingButtonText}>購入を復元</Text>}
                </TouchableOpacity>
              </View>
            )}
            {hasAppleSubscription && (
              <TouchableOpacity style={styles.manageBillingButton} onPress={openAppleSubscriptions}>
                <Text style={styles.manageBillingButtonText}>Appleの購読を管理する</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.logoutButton} onPress={confirmLogout}><Ionicons name="log-out-outline" size={19} color="#DC2626" /><Text style={styles.logoutText}>ログアウト</Text></TouchableOpacity>
            <TouchableOpacity style={styles.deleteAccountLink} onPress={() => { onClose(); router.push('/settings/delete-account'); }}><Text style={styles.deleteAccountLinkText}>退会をご希望の方はこちら</Text></TouchableOpacity>
          </ScrollView>
        </View>
      </View>
      <Modal visible={dialog !== null} transparent animationType="fade" onRequestClose={() => setDialog(null)}>
        <View style={styles.dialogOverlay}><View style={styles.dialog}>
          <View style={styles.dialogHeader}><Text style={styles.dialogTitle}>{dialog === 'name' ? '名前変更' : dialog === 'email' ? 'メールアドレス変更' : 'ユーザーID変更'}</Text><TouchableOpacity onPress={() => setDialog(null)}><Ionicons name="close" size={22} color={colors.ink} /></TouchableOpacity></View>
          <Text style={styles.dialogHelp}>{dialog === 'name' ? `現在: ${displayName || '未設定'}` : dialog === 'email' ? `現在: ${email}` : `現在: ${shareId || '未設定'}`}</Text>
          <TextInput style={styles.input} value={dialog === 'name' ? newDisplayName : dialog === 'email' ? newEmail : newShareId} onChangeText={dialog === 'name' ? setNewDisplayName : dialog === 'email' ? setNewEmail : setNewShareId} placeholder={dialog === 'name' ? '名前（50文字以内）' : dialog === 'email' ? '新しいメールアドレス' : '新しいユーザーID'} autoCapitalize={dialog === 'name' ? 'sentences' : 'none'} maxLength={dialog === 'name' ? 50 : undefined} />
          <TouchableOpacity style={styles.saveButton} onPress={dialog === 'name' ? submitDisplayName : dialog === 'email' ? submitEmail : submitShareId} disabled={saving}>{saving ? <ActivityIndicator color={colors.accentContrastText} /> : <Text style={styles.saveText}>変更する</Text>}</TouchableOpacity>
        </View></View>
      </Modal>
    </Modal>
  );
}

const getStyles = (colors: ThemeColors, scheme: SchemeKey) => StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(32,27,44,0.48)', alignItems: 'flex-end' },
  panel: { width: '100%', maxWidth: 440, height: '100%', backgroundColor: colors.surface, paddingHorizontal: 26, paddingTop: 28, paddingBottom: 24, shadowColor: '#1C1133', shadowOpacity: 0.2, shadowRadius: 28 },
  panelHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingBottom: 22 },
  menuScroll: { flex: 1, minHeight: 0 },
  eyebrow: { color: colors.accent, fontWeight: '800', fontSize: 11, letterSpacing: 1.5, marginBottom: 4 }, title: { color: colors.ink, fontSize: 24, fontWeight: '800' },
  closeButton: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' },
  profileCard: { backgroundColor: colors.accentSoft, borderRadius: 14, padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatar: { width: 54, height: 54, borderRadius: 27, backgroundColor: colors.surface, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }, avatarImage: { width: '100%', height: '100%', borderRadius: 27 },
  profileCopy: { flex: 1, minWidth: 0 }, profileName: { color: colors.ink, fontSize: 16, fontWeight: '800' }, email: { color: colors.muted, fontSize: 12, marginTop: 3 },
  avatarButton: { minHeight: 38, borderWidth: 1, borderColor: colors.accent, borderRadius: 9, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' }, avatarButtonText: { color: colors.accentDark, fontSize: 12, fontWeight: '700' }, removeAvatar: { color: colors.muted, textAlign: 'right', fontSize: 12, marginTop: 8 },
  menuGroup: { marginTop: 22, borderWidth: 1, borderColor: colors.border, borderRadius: 14, overflow: 'hidden' }, menuItem: { minHeight: 64, paddingHorizontal: 15, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: 1, borderBottomColor: colors.border }, shareMenuItem: { paddingVertical: 10 }, iconBox: { width: 34, height: 34, borderRadius: 9, backgroundColor: colors.accentSoft, alignItems: 'center', justifyContent: 'center' }, menuLabel: { color: colors.ink, fontSize: 14, fontWeight: '600' }, shareCopy: { flex: 1 }, shareUrlRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3 }, shareUrl: { color: colors.muted, fontSize: 10, flexShrink: 1 }, travelShareRow: { minHeight: 30, marginTop: 5, flexDirection: 'row', alignItems: 'center' }, travelShareLabel: { color: colors.ink, fontSize: 11, fontWeight: '600' }, travelShareLabelDisabled: { color: colors.muted, opacity: 0.55 }, shareToggles: { alignSelf: 'stretch', justifyContent: 'space-between', alignItems: 'center' }, travelShareSwitch: { transform: [{ scaleX: 0.72 }, { scaleY: 0.72 }] },
  logoutButton: { marginTop: 18, minHeight: 52, borderRadius: 11, backgroundColor: scheme === 'dark' ? 'rgba(220,38,38,0.16)' : '#FEF2F2', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 }, logoutText: { color: scheme === 'dark' ? '#F87171' : '#DC2626', fontWeight: '700' },
  deleteAccountLink: { marginTop: 14, alignItems: 'center', paddingVertical: 6 }, deleteAccountLinkText: { color: colors.muted, fontSize: 12, textDecorationLine: 'underline' },
  planCard: { marginTop: 18, minHeight: 44, borderRadius: 11, backgroundColor: colors.accentSoft, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 14 }, planCardText: { color: colors.ink, fontSize: 13, fontWeight: '600', flex: 1 },
  trialCard: { marginTop: 18, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.accentSoft, padding: 16 }, trialTitle: { color: colors.accentDark, fontSize: 15, fontWeight: '800' }, trialDescription: { color: colors.muted, fontSize: 12, marginTop: 6, lineHeight: 18 },
  trialButton: { marginTop: 14, minHeight: 44, borderRadius: 10, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }, trialButtonText: { color: colors.accentContrastText, fontWeight: '800', fontSize: 13 },
  upgradeButton: { marginTop: 12, minHeight: 48, borderRadius: 10, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 }, upgradeButtonText: { color: colors.accentContrastText, fontWeight: '800', fontSize: 13, textAlign: 'center' },
  premiumDetailsLink: { alignSelf: 'flex-start', paddingVertical: 8 },
  appleLegalLinks: { marginTop: 12, gap: 8 },
  manageBillingButton: { marginTop: 12, minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: colors.accent, alignItems: 'center', justifyContent: 'center' }, manageBillingButtonText: { color: colors.accentDark, fontWeight: '700', fontSize: 13 },
  dialogOverlay: { flex: 1, backgroundColor: 'rgba(32,27,44,0.48)', alignItems: 'center', justifyContent: 'center', padding: 20 }, dialog: { width: '100%', maxWidth: 480, backgroundColor: colors.surface, borderRadius: 16, padding: 24 }, dialogHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, dialogTitle: { color: colors.ink, fontSize: 20, fontWeight: '800' }, dialogHelp: { color: colors.muted, fontSize: 13, marginTop: 18, marginBottom: 8 }, input: { minHeight: 48, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 14, color: colors.ink }, saveButton: { marginTop: 18, minHeight: 48, borderRadius: 10, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }, saveText: { color: colors.accentContrastText, fontWeight: '800' },
});
