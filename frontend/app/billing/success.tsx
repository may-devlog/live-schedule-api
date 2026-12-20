// app/billing/success.tsx - Stripe Checkout完了後の戻り先ページ
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, TouchableOpacity } from 'react-native';
import { useRouter } from 'expo-router';
import { authenticatedFetch, getApiUrl } from '../../utils/api';
import { useTheme, type ThemeColors } from '../../contexts/ThemeContext';

export default function BillingSuccessScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const [status, setStatus] = useState<'checking' | 'confirmed' | 'pending'>('checking');

  const [isTrial, setIsTrial] = useState(false);

  useEffect(() => {
    let cancelled = false;

    // Webhookの反映には数秒かかることがあるため、plan-statusを数回リトライして確認する
    const checkPlanStatus = async (attempt: number) => {
      try {
        const response = await authenticatedFetch(getApiUrl('/auth/plan-status'));
        const data = await response.json();
        if (cancelled) return;
        if (response.ok && data.plan === 'premium') {
          setIsTrial(Boolean(data.subscription_trial));
          setStatus('confirmed');
          return;
        }
      } catch {
        // 無視して再試行する
      }
      if (cancelled) return;
      if (attempt >= 5) {
        setStatus('pending');
        return;
      }
      setTimeout(() => checkPlanStatus(attempt + 1), 1500);
    };

    checkPlanStatus(0);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <View style={styles.container}>
      {status === 'checking' && (
        <>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={styles.message}>お申し込み状況を確認しています…</Text>
        </>
      )}
      {status === 'confirmed' && (
        <>
          <Text style={styles.successIcon}>✓</Text>
          <Text style={styles.title}>プレミアムプランへようこそ</Text>
          <Text style={styles.message}>{isTrial
            ? '無料トライアルを開始しました。終了日と解約の手続きは、アカウントメニューで確認できます。解約しない場合は、終了後に有料プランへ自動で移行します。'
            : 'お申し込みが完了し、プレミアム機能がご利用いただけるようになりました。'}</Text>
        </>
      )}
      {status === 'pending' && (
        <>
          <Text style={styles.title}>お申し込みを受け付けました</Text>
          <Text style={styles.message}>反映まで少し時間がかかる場合があります。しばらくしてからアカウントメニューでご確認ください。</Text>
        </>
      )}
      <TouchableOpacity style={styles.button} onPress={() => router.replace('/')}>
        <Text style={styles.buttonText}>ホームに戻る</Text>
      </TouchableOpacity>
    </View>
  );
}

const getStyles = (colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20, backgroundColor: colors.background },
  title: { fontSize: 22, fontWeight: '800', marginTop: 16, marginBottom: 12, color: colors.ink, textAlign: 'center' },
  message: { fontSize: 15, textAlign: 'center', marginBottom: 24, color: colors.muted, lineHeight: 22 },
  successIcon: { fontSize: 56, color: colors.accent },
  button: { backgroundColor: colors.accent, paddingHorizontal: 24, paddingVertical: 14, borderRadius: 10, marginTop: 8 },
  buttonText: { color: colors.accentContrastText, fontSize: 16, fontWeight: '700' },
});
