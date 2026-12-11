import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '@/contexts/AuthContext';
import { IconEye, IconEyeOff } from '@/components/FeatherSvgIcons';
import { AuthHeader, BrandMark, PublicFooter } from '@/components/GenBGTBrand';
import { useTheme, type ThemeColors } from '@/contexts/ThemeContext';
import { API_BASE } from '@/constants/api';
import { ResendVerificationButton } from '@/components/ResendVerificationButton';

// 新規ユーザー登録の受付可否はバックエンドの環境変数 ALLOW_USER_REGISTRATION で切り替える。
// 停止中はフォームを送信しても必ず失敗するため、送信前に案内して入力自体をできないようにする。
// 状態を取得できなかったときは受付中として扱い、可否の最終判定は登録APIに任せる。
type RegistrationStatus = 'checking' | 'open' | 'suspended';
const REGISTRATION_STATUS_TIMEOUT_MS = 5000;

export default function RegisterScreen() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [shareId, setShareId] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [registrationStatus, setRegistrationStatus] = useState<RegistrationStatus>('checking');
  // 登録に成功したら、ログイン画面へ移らずに「確認メールを送信しました」の案内を表示する
  const [sentEmail, setSentEmail] = useState<string | null>(null);
  // 確認メールの送信要求がメール送信サービスに受け付けられたか（false のときは再送を主な操作として案内する）
  const [emailSent, setEmailSent] = useState(true);
  const { register } = useAuth();
  const router = useRouter();
  const registrationSuspended = registrationStatus === 'suspended';
  const formLocked = registrationStatus !== 'open';

  useEffect(() => {
    let cancelled = false;
    // 状態確認は補助的なものなので、応答や本文の受信が止まっても入力欄を無効にしたままにしない。
    // 上限時間で中断し、取得失敗時と同じく受付中として扱う（中断は本文の読み取り中にも効く）。
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REGISTRATION_STATUS_TIMEOUT_MS);
    const checkRegistrationStatus = async () => {
      try {
        const res = await fetch(`${API_BASE}/auth/registration-status`, { signal: controller.signal });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const data = await res.json();
        if (!cancelled) setRegistrationStatus(data?.enabled === false ? 'suspended' : 'open');
      } catch (statusError) {
        if (!cancelled) {
          console.warn('[Register] Failed to load registration status:', statusError);
          setRegistrationStatus('open');
        }
      } finally {
        clearTimeout(timeoutId);
      }
    };
    checkRegistrationStatus();
    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, []);

  const handleSubmit = async () => {
    if (!email.trim() || !password.trim() || !shareId.trim()) {
      setError('メールアドレス、パスワード、ユーザーIDを入力してください');
      return;
    }

    if (shareId.length < 3 || shareId.length > 20) {
      setError('ユーザーIDは3文字以上20文字以下で入力してください');
      return;
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(shareId)) {
      setError('ユーザーIDは英数字、ハイフン、アンダースコアのみ使用できます');
      return;
    }

    if (password.length < 8 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
      setError('パスワードは8文字以上で、英字と数字をそれぞれ1文字以上含めてください');
      return;
    }

    try {
      setLoading(true);
      setError(null);
      const result = await register(email.trim(), password, shareId.trim());
      // 許可リスト経由の登録ではサーバーが正規化したアドレスで保存するため、応答のアドレスを表示する
      setSentEmail(result?.email || email.trim());
      setEmailSent(result?.verification_email_sent !== false);
      setPassword('');
    } catch (submitError: any) {
      setError(submitError?.message || '登録に失敗しました');
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.page}>
      <AuthHeader />
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.decorLeft} />
        <View style={styles.decorRight} />
        <View style={styles.main}>
          {sentEmail ? (
          <View style={styles.form}>
            <View style={styles.logoWrap}><BrandMark size={58} /></View>
            {emailSent ? (
              <>
                <Text style={styles.title}>確認メールを送信しました</Text>
                <Text style={styles.subtitle}>
                  <Text style={styles.sentEmail}>{sentEmail}</Text>
                  {' 宛てに、メールアドレス確認用のリンクをお送りしました。'}
                </Text>
                <View style={styles.sentInfoBox}>
                  <Text style={styles.sentInfoText}>メール内のリンクを開くと登録が完了し、ログインできるようになります。リンクの有効期限は24時間です。</Text>
                  <Text style={[styles.sentInfoText, styles.sentInfoTextSpaced]}>メールが届かない場合は、迷惑メールフォルダもご確認ください。それでも見つからないときや、リンクの期限が切れたときは、下のボタンから再送できます。</Text>
                </View>
                <TouchableOpacity style={styles.registerButton} onPress={() => router.replace('/login')}>
                  <Text style={styles.registerButtonText}>ログイン画面へ</Text>
                </TouchableOpacity>
                <View style={styles.resendWrap}>
                  <ResendVerificationButton email={sentEmail} initialCooldown />
                </View>
              </>
            ) : (
              <>
                <Text style={styles.title}>確認メールを送信できませんでした</Text>
                <Text style={styles.subtitle}>
                  {'アカウントは作成されましたが、 '}
                  <Text style={styles.sentEmail}>{sentEmail}</Text>
                  {' 宛ての確認メールを送信できませんでした。'}
                </Text>
                <View style={styles.sentInfoBox}>
                  <Text style={styles.sentInfoText}>少し時間をおいてから、下のボタンで確認メールを再送してください。ログイン画面からも再送できます。</Text>
                </View>
                <View style={styles.resendWrap}>
                  <ResendVerificationButton email={sentEmail} variant="primary" />
                </View>
                <TouchableOpacity style={[styles.loginLinkButton, styles.resendWrap]} onPress={() => router.replace('/login')}>
                  <Text style={styles.loginLinkText}>ログイン画面へ</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
          ) : (
          <View style={styles.form}>
            <View style={styles.logoWrap}><BrandMark size={58} /></View>
            <Text style={styles.title}>新規登録</Text>
            <Text style={styles.subtitle}>GenBGTのアカウントを作成しましょう。</Text>

            {registrationSuspended && (
              <View style={styles.noticeBox}>
                <Text style={styles.noticeTitle}>現在、新規ユーザー登録を停止しています</Text>
                <Text style={styles.noticeBody}>大変申し訳ございませんが、しばらくお待ちください。既にアカウントをお持ちの方はログインしてご利用いただけます。</Text>
              </View>
            )}

            <Text style={styles.label}>メールアドレス</Text>
            <TextInput
              style={styles.input}
              placeholder="you@example.com"
              placeholderTextColor="#A6A0AE"
              value={email}
              onChangeText={(text) => { setEmail(text); setError(null); }}
              onBlur={() => setEmail(email.trim())}
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!loading && !formLocked}
            />

            <Text style={styles.label}>ユーザーID</Text>
            <TextInput
              style={styles.input}
              placeholder="3-20文字、英数字・ハイフン・アンダースコア"
              placeholderTextColor="#A6A0AE"
              value={shareId}
              onChangeText={(text) => { setShareId(text); setError(null); }}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!loading && !formLocked}
            />

            <Text style={styles.label}>パスワード</Text>
            <View style={styles.passwordContainer}>
              <TextInput
                style={styles.passwordInput}
                placeholder="8文字以上・英字と数字を含む"
                placeholderTextColor="#A6A0AE"
                value={password}
                onChangeText={(text) => { setPassword(text); setError(null); }}
                secureTextEntry={!showPassword}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!loading && !formLocked}
                underlineColorAndroid="transparent"
              />
              <TouchableOpacity style={styles.passwordToggle} onPress={() => setShowPassword(!showPassword)} disabled={loading} accessibilityLabel="パスワードを表示">
                {showPassword ? <IconEye size={19} color={colors.muted} /> : <IconEyeOff size={19} color={colors.muted} />}
              </TouchableOpacity>
            </View>

            {!!error && <View style={styles.errorBox}><Text style={styles.errorText}>{error}</Text></View>}

            <TouchableOpacity
              style={[styles.registerButton, (loading || formLocked) && styles.buttonDisabled]}
              onPress={handleSubmit}
              disabled={loading || formLocked}
            >
              {loading ? <ActivityIndicator color={colors.accentContrastText} /> : <Text style={styles.registerButtonText}>登録</Text>}
            </TouchableOpacity>

            <View style={styles.dividerRow}><View style={styles.divider} /><Text style={styles.dividerText}>または</Text><View style={styles.divider} /></View>

            <TouchableOpacity style={styles.loginLinkButton} onPress={() => router.push('/login')} disabled={loading}>
              <Text style={styles.loginLinkText}>ログイン画面に戻る</Text>
            </TouchableOpacity>
          </View>
          )}
          <Text style={styles.tagline}>ライブの予定と費用を、ひとつの場所に。</Text>
        </View>
        <PublicFooter compact />
      </ScrollView>
    </View>
  );
}

const cardShadow = Platform.OS === 'web' ? ({ boxShadow: '0 18px 50px rgba(46,16,101,0.10)' } as any) : {};

const getStyles = (colors: ThemeColors) => StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.surfaceAlt },
  scrollContent: { flexGrow: 1 },
  main: { flex: 1, minHeight: 720, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24, paddingVertical: 54, zIndex: 1 },
  form: { width: '100%', maxWidth: 460, backgroundColor: colors.surface, borderRadius: 24, borderWidth: 1, borderColor: colors.border, padding: 38, ...cardShadow },
  logoWrap: { alignItems: 'center', marginBottom: 20 },
  title: { color: colors.ink, fontSize: 28, fontWeight: '800', textAlign: 'center', letterSpacing: -0.4 },
  subtitle: { color: colors.muted, fontSize: 14, lineHeight: 21, textAlign: 'center', marginTop: 9, marginBottom: 20 },
  noticeBox: { backgroundColor: '#FFFBEB', borderRadius: 12, padding: 16, marginBottom: 24, borderLeftWidth: 4, borderLeftColor: '#D97706' },
  noticeTitle: { color: '#92400E', fontSize: 15, fontWeight: '800', marginBottom: 6 },
  noticeBody: { color: '#92400E', fontSize: 13, lineHeight: 20 },
  sentEmail: { color: colors.ink, fontWeight: '800' },
  sentInfoBox: { backgroundColor: colors.surfaceAlt, borderRadius: 12, padding: 16, borderWidth: 1, borderColor: colors.border },
  sentInfoText: { color: colors.muted, fontSize: 13, lineHeight: 20 },
  sentInfoTextSpaced: { marginTop: 8 },
  resendWrap: { marginTop: 14 },
  label: { color: colors.ink, fontSize: 14, fontWeight: '700', marginBottom: 8 },
  input: { height: 50, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 14, fontSize: 15, color: colors.ink, backgroundColor: colors.surface, marginBottom: 18 },
  passwordContainer: { height: 50, flexDirection: 'row', alignItems: 'stretch', borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.surface, overflow: 'hidden' },
  passwordInput: { flex: 1, minWidth: 0, paddingHorizontal: 14, fontSize: 15, color: colors.ink },
  passwordToggle: { width: 48, alignItems: 'center', justifyContent: 'center' },
  errorBox: { backgroundColor: '#FEF2F2', borderRadius: 8, padding: 11, marginTop: 14 },
  errorText: { color: '#C2414B', fontSize: 13, lineHeight: 18 },
  registerButton: { height: 50, backgroundColor: colors.accent, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginTop: 20 },
  buttonDisabled: { opacity: 0.4 },
  registerButtonText: { color: colors.accentContrastText, fontSize: 15, fontWeight: '800' },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginVertical: 20 },
  divider: { flex: 1, height: 1, backgroundColor: colors.border },
  dividerText: { color: colors.muted, fontSize: 12 },
  loginLinkButton: { height: 50, borderWidth: 1, borderColor: colors.accent, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  loginLinkText: { color: colors.accent, fontSize: 14, fontWeight: '700' },
  tagline: { color: colors.muted, fontSize: 14, marginTop: 28, textAlign: 'center' },
  decorLeft: { position: 'absolute', width: 360, height: 360, borderRadius: 180, left: -200, top: 170, backgroundColor: colors.accentSoft, opacity: 0.55 },
  decorRight: { position: 'absolute', width: 300, height: 300, borderRadius: 150, right: -150, top: 250, backgroundColor: colors.accentSoft, opacity: 0.55 },
});
