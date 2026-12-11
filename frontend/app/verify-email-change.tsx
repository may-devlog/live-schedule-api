// app/verify-email-change.tsx - メールアドレス変更確認ページ
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, TouchableOpacity } from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { getApiUrl } from '../utils/api';
import { useAuth } from '../contexts/AuthContext';
import { useTheme, type ThemeColors } from '../contexts/ThemeContext';

export default function VerifyEmailChangeScreen() {
  const router = useRouter();
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const { token } = useLocalSearchParams<{ token?: string }>();
  const { refreshEmailFromServer } = useAuth();
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>('loading');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!token) {
      setStatus('error');
      setMessage('確認トークンが指定されていません');
      return;
    }

    const verifyEmailChange = async () => {
      try {
        const res = await fetch(getApiUrl('/auth/verify-email-change'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token }),
        });

        const data = await res.json();

        if (!res.ok) {
          setStatus('error');
          setMessage(data.error || 'メールアドレス変更に失敗しました');
          return;
        }

        // 応答の new_email はそのまま保存せず、ログイン中のアカウントの最新アドレスをAPIから取り直す。
        // 別アカウントでログイン中のブラウザーで開いても、そのアカウント自身のアドレスが保たれる。
        // 変更自体は確定済みなので成功表示にするが、取り直しに失敗したときは表示が古い可能性を案内する。
        const synced = await refreshEmailFromServer();

        setStatus('success');
        const baseMessage = data.message || 'メールアドレスの変更が完了しました';
        setMessage(
          synced
            ? baseMessage
            : `${baseMessage}\nアプリに表示されるメールアドレスが古いままの場合は、新しいメールアドレスでログインし直してください。`
        );
      } catch (error: any) {
        setStatus('error');
        setMessage(error.message || 'メールアドレス変更に失敗しました');
      }
    };

    verifyEmailChange();
  }, [token]);

  return (
    <View style={styles.container}>
      {status === 'loading' && (
        <>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={styles.message}>メールアドレス変更を確認中...</Text>
        </>
      )}

      {status === 'success' && (
        <>
          <Text style={styles.successIcon}>✓</Text>
          <Text style={styles.title}>メールアドレス変更完了</Text>
          <Text style={styles.message}>{message}</Text>
          <TouchableOpacity
            style={styles.button}
            onPress={() => router.replace('/')}
          >
            <Text style={styles.buttonText}>ホームに戻る</Text>
          </TouchableOpacity>
        </>
      )}

      {status === 'error' && (
        <>
          <Text style={styles.errorIcon}>✗</Text>
          <Text style={styles.title}>エラー</Text>
          <Text style={styles.errorMessage}>{message}</Text>
          <TouchableOpacity
            style={styles.button}
            onPress={() => router.replace('/')}
          >
            <Text style={styles.buttonText}>ホームに戻る</Text>
          </TouchableOpacity>
        </>
      )}
    </View>
  );
}

const getStyles = (colors: ThemeColors) => StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
    backgroundColor: colors.surfaceAlt,
  },
  title: {
    fontSize: 24,
    fontWeight: 'bold',
    marginBottom: 16,
    color: colors.ink,
  },
  message: {
    fontSize: 16,
    textAlign: 'center',
    marginBottom: 24,
    color: colors.muted,
  },
  errorMessage: {
    fontSize: 16,
    textAlign: 'center',
    marginBottom: 24,
    color: '#C2414B',
  },
  successIcon: {
    fontSize: 64,
    color: '#16A34A',
    marginBottom: 16,
  },
  errorIcon: {
    fontSize: 64,
    color: '#C2414B',
    marginBottom: 16,
  },
  button: {
    backgroundColor: colors.accent,
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 10,
  },
  buttonText: {
    color: colors.accentContrastText,
    fontSize: 16,
    fontWeight: '600',
  },
});

