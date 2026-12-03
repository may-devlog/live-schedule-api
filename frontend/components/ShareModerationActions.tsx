import { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { useAuth } from '../contexts/AuthContext';
import { useTheme } from '../contexts/ThemeContext';
import { authenticatedFetch, getApiUrl } from '../utils/api';

export function ShareModerationActions({ shareId }: { shareId?: string }) {
  const { isAuthenticated, isLoading } = useAuth();
  const { colors } = useTheme();
  const router = useRouter();
  const path = usePathname();
  const [action, setAction] = useState<'report' | 'block' | null>(null);
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  if (!shareId || isLoading) return null;
  if (!isAuthenticated) {
    return (
      <Pressable onPress={() => router.push('/login')} style={styles.section}>
        <Text style={{ color: colors.accent }}>通報・ブロックするにはログイン</Text>
      </Pressable>
    );
  }

  const submit = async () => {
    if (!action || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await authenticatedFetch(getApiUrl(`/share/${encodeURIComponent(shareId)}/${action}`), {
        method: 'POST',
        ...(action === 'report' && {
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, reason }),
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || '処理できませんでした。時間をおいて再度お試しください。');
      }
      if (action === 'block') router.replace('/find-user');
      else {
        setAction(null);
        setReason('');
        setMessage('通報を受け付けました。運営が確認します。');
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '処理できませんでした');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.section}>
      <View style={styles.row}>
        <Pressable disabled={busy} onPress={() => { setAction('report'); setMessage(''); }}>
          <Text style={{ color: colors.accent }}>この内容を通報</Text>
        </Pressable>
        <Pressable disabled={busy} onPress={() => { setAction('block'); setMessage(''); }}>
          <Text style={{ color: colors.accent }}>このユーザーをブロック</Text>
        </Pressable>
      </View>
      {action === 'report' && (
        <TextInput
          accessibilityLabel="通報理由"
          placeholder="通報理由を入力"
          placeholderTextColor={colors.accent}
          value={reason}
          onChangeText={setReason}
          editable={!busy}
          maxLength={500}
          multiline
          style={[styles.input, { color: colors.accent, borderColor: colors.accent }]}
        />
      )}
      {action === 'block' && (
        <Text style={{ color: colors.accent }}>このアカウントで閲覧するとき、このユーザーの共有情報を非表示にします。</Text>
      )}
      {action && (
        <View style={styles.row}>
          <Pressable disabled={busy} onPress={() => setAction(null)}>
            <Text style={{ color: colors.accent }}>キャンセル</Text>
          </Pressable>
          <Pressable disabled={busy || (action === 'report' && !reason.trim())} onPress={submit}>
            <Text style={{ color: colors.accent }}>{busy ? '処理中…' : action === 'report' ? '通報を送信' : 'ブロックする'}</Text>
          </Pressable>
        </View>
      )}
      {!!message && <Text accessibilityLiveRegion="polite" style={{ color: colors.accent }}>{message}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 12, paddingVertical: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 20 },
  input: { borderRadius: 8, borderWidth: 1, minHeight: 64, padding: 10 },
});
