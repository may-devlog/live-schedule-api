import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { Stack, usePathname, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts } from 'expo-font';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as Notifications from 'expo-notifications';
import 'react-native-reanimated';

import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { ThemeProvider as AppThemeProvider, useTheme } from '@/contexts/ThemeContext';
import { appleBilling, syncApplePurchase, type ApplePurchase } from '@/utils/appleBilling';
import { cancelGooglePlayPurchase, googlePlayBilling, syncGooglePlayPurchase } from '@/utils/googlePlayBilling';
import { authenticatedFetch, getApiUrl } from '@/utils/api';
import { ErrorBoundary } from '@/components/ErrorBoundary';

SplashScreen.preventAutoHideAsync().catch(() => {});

// Tab navigation removed - using direct routing instead
// export const unstable_settings = {
//   anchor: '(tabs)',
// };

function RootLayoutNav() {
  const { scheme } = useTheme();
  const pathname = usePathname();
  const router = useRouter();
  const { token, email } = useAuth();

  useEffect(() => {
    const billing = googlePlayBilling;
    if (!billing || !token || !email) return;
    let active = true;
    let recovering = false;
    const recoverPurchases = async () => {
      if (recovering) return;
      recovering = true;
      try {
        if (active) await restorePurchases().catch(() => {});
        const attempts = await billing.unlaunchedPurchasesAfterRestart(email);
        for (const attempt of attempts) {
          if (!active) return;
          await cancelGooglePlayPurchase(attempt);
          await billing.forgetUnlaunchedPurchase(email, attempt);
        }
      } finally {
        recovering = false;
      }
    };
    const restorePurchases = async () => {
      const response = await authenticatedFetch(getApiUrl('/auth/plan-status'));
      if (!response.ok || !active) return;
      const { google_play_product_id: productId } = await response.json();
      if (!productId || !active) return;
      const purchases = await billing.purchases();
      if (!active) return;
      await Promise.allSettled(purchases.filter(purchase =>
        purchase.productIds.includes(productId)
      ).map(async purchase => {
        await syncGooglePlayPurchase(purchase);
        if (purchase.attemptId) await billing.forgetUnlaunchedPurchase(email, purchase.attemptId);
      }));
    };
    const appState = AppState.addEventListener('change', state => {
      if (state === 'active') recoverPurchases().catch(() => {});
    });
    recoverPurchases().catch(() => {});
    return () => {
      active = false;
      appState.remove();
    };
  }, [token, email]);

  useEffect(() => {
    const billing = appleBilling;
    if (!billing || !token) return;
    let active = true;
    const sync = async (purchase: ApplePurchase) => {
      const response = await authenticatedFetch(getApiUrl('/auth/plan-status'));
      if (!response.ok || !active) return;
      const { apple_product_id } = await response.json();
      if (active && purchase.productId === apple_product_id) {
        await syncApplePurchase(purchase);
      }
    };
    const retryUnfinished = () => {
      billing.purchases(false).then(purchases => Promise.allSettled(purchases.map(sync))).catch(() => {});
    };
    const updates = billing.addListener('transactionUpdated', purchase => {
      sync(purchase).catch(() => {});
    });
    const appState = AppState.addEventListener('change', state => {
      if (state === 'active') retryUnfinished();
    });
    retryUnfinished();
    return () => {
      active = false;
      updates.remove();
      appState.remove();
    };
  }, [token]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    // プッシュ通知をタップして開いた場合、通知種別に応じた詳細画面へ遷移する。
    // URLには内部idではなく、ユーザーごとの連番を使用する。
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data;
      const trafficUserSeq = data?.traffic_user_seq;
      const scheduleUserSeq = data?.schedule_user_seq;
      if (data?.notification_type === 'traffic_reservation_start' && trafficUserSeq != null) {
        router.push(`/traffic/${trafficUserSeq}`);
      } else if (scheduleUserSeq != null) {
        router.push(`/live/${scheduleUserSeq}`);
      }
    });
    return () => subscription.remove();
  }, [router]);

  // @expo/vector-icons のフォントを起動時に確実に読み込む（Web/ネイティブ両方）
  const [fontsLoaded] = useFonts({
    ...Ionicons.font,
  });

  useEffect(() => {
    if (fontsLoaded) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [fontsLoaded]);

  useEffect(() => {
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      document.title = 'GenBGT';
    }
  }, [pathname]);

  // Webの静的書き出しはuseFontsが解決済みの状態でHTMLを生成するが、実際のブラウザでは
  // フォント読み込みは非同期のため、初回描画時点ではfontsLoadedがfalseになる。ここでnullを
  // 返すと静的HTML(フル描画済み)とクライアントの初回描画(null)が一致せずハイドレーションに
  // 失敗し(React error #418)、react-native-webのスタイル解決が壊れて本文全体が真っ白になる。
  // ネイティブはハイドレーションが無いため従来どおりフォント読み込み完了を待つ。
  if (!fontsLoaded && Platform.OS !== 'web') {
    return null;
  }

  return (
    <SafeAreaProvider>
      <ThemeProvider value={scheme === 'dark' ? DarkTheme : DefaultTheme}>
        <Stack
          screenOptions={{
            headerShown: false, // デフォルトでヘッダーを非表示
            title: 'GenBGT',
          }}
        >
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="modal" options={{ presentation: 'modal', title: 'Modal' }} />
        </Stack>
        <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}

export default function RootLayout() {
  return (
    <AuthProvider>
      <AppThemeProvider>
        <ErrorBoundary>
          <RootLayoutNav />
        </ErrorBoundary>
      </AppThemeProvider>
    </AuthProvider>
  );
}
