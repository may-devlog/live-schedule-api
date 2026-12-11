// 確認メールの再送ボタン。登録完了画面とログイン画面（メール未確認時）で使う。
// サーバー側でも同じアカウントへの再送間隔を制限しているが、連打を防ぐため画面でも一定時間ボタンを押せなくする。
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useAuth } from '@/contexts/AuthContext';
import { useTheme, type ThemeColors } from '@/contexts/ThemeContext';

const RESEND_COOLDOWN_SECONDS = 60;

type Props = {
  email: string;
  // primary: 塗りつぶしのボタン（送信失敗時など、再送が主な操作のとき）。outline: 枠線のボタン
  variant?: 'primary' | 'outline';
  // 画面を開いた直後に送信済みの場合は、最初から待ち時間を設ける
  initialCooldown?: boolean;
};

export function ResendVerificationButton({ email, variant = 'outline', initialCooldown = false }: Props) {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const { resendVerificationEmail } = useAuth();
  const [sending, setSending] = useState(false);
  const [cooldown, setCooldown] = useState(initialCooldown ? RESEND_COOLDOWN_SECONDS : 0);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const handlePress = async () => {
    if (sending || cooldown > 0 || !email.trim()) return;
    try {
      setSending(true);
      setResult(null);
      const message = await resendVerificationEmail(email);
      setResult({ ok: true, message });
      setCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (error: any) {
      setResult({ ok: false, message: error?.message || '確認メールを再送できませんでした' });
    } finally {
      setSending(false);
    }
  };

  const disabled = sending || cooldown > 0 || !email.trim();
  const primary = variant === 'primary';
  const label = cooldown > 0 ? `確認メールを再送する（${cooldown}秒後に再送できます）` : '確認メールを再送する';

  return (
    <View>
      <TouchableOpacity
        style={[primary ? styles.primaryButton : styles.outlineButton, disabled && styles.disabled]}
        onPress={handlePress}
        disabled={disabled}
        accessibilityRole="button"
      >
        {sending ? (
          <ActivityIndicator color={primary ? colors.accentContrastText : colors.accent} />
        ) : (
          <Text style={primary ? styles.primaryText : styles.outlineText}>{label}</Text>
        )}
      </TouchableOpacity>
      {!!result && (
        <Text style={[styles.resultText, result.ok ? styles.resultOk : styles.resultError]}>{result.message}</Text>
      )}
    </View>
  );
}

const getStyles = (colors: ThemeColors) => StyleSheet.create({
  primaryButton: { minHeight: 50, backgroundColor: colors.accent, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  primaryText: { color: colors.accentContrastText, fontSize: 15, fontWeight: '800', textAlign: 'center' },
  outlineButton: { minHeight: 50, borderWidth: 1, borderColor: colors.accent, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  outlineText: { color: colors.accent, fontSize: 14, fontWeight: '700', textAlign: 'center' },
  disabled: { opacity: 0.55 },
  resultText: { fontSize: 13, lineHeight: 19, marginTop: 10, textAlign: 'center' },
  resultOk: { color: colors.muted },
  resultError: { color: '#C2414B' },
});
