import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_BASE } from '../constants/api';
import { setUnauthorizedHandler } from '../utils/api';
import { getExpoPushTokenSilently, registerPushTokenWithServer, unregisterPushTokenFromServer } from '../utils/pushNotifications';
import { getSecureItemWithMigration, setSecureItem, removeSecureItem } from '../utils/secure-token-storage';

interface AuthResponse {
  token: string | null;
  email: string;
  email_verified: boolean;
  // 新規登録時のみ返る: 確認メールの送信要求が受け付けられたか
  verification_email_sent?: boolean;
}

interface AuthContextType {
  token: string | null;
  email: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (email: string, password: string) => Promise<AuthResponse>;
  register: (email: string, password: string, shareId: string) => Promise<AuthResponse>;
  resendVerificationEmail: (email: string) => Promise<string>;
  logout: () => Promise<void>;
  changeEmail: (newEmail: string) => Promise<void>;
  updateEmail: (newEmail: string) => Promise<void>;
  reloadAuth: () => Promise<void>;
  refreshEmailFromServer: () => Promise<boolean>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const TOKEN_KEY = '@auth_token';
const EMAIL_KEY = '@auth_email';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    // 起動時に保存された認証情報を読み込む
    loadAuth();
  }, []);

  const loadAuth = async () => {
    try {
      const [savedToken, savedEmail] = await Promise.all([
        getSecureItemWithMigration(TOKEN_KEY),
        AsyncStorage.getItem(EMAIL_KEY),
      ]);
      if (savedToken && savedEmail) {
        setToken(savedToken);
        setEmail(savedEmail);
      }
    } catch (error) {
      console.error('Failed to load auth:', error);
    } finally {
      setIsLoading(false);
    }
  };

  const login = async (email: string, password: string): Promise<AuthResponse> => {
    try {
      const res = await fetch(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'Login failed' }));
        throw new Error(errorData.error || 'ログインに失敗しました');
      }

      const data: AuthResponse = await res.json();
      
      if (data.token) {
        await Promise.all([
          setSecureItem(TOKEN_KEY, data.token),
          AsyncStorage.setItem(EMAIL_KEY, data.email),
        ]);
        setToken(data.token);
        setEmail(data.email);

        // 通知の許可が既におりている端末では、サイレントにプッシュトークンを再登録する
        // （初回の許可リクエストは通知設定画面から行う）
        getExpoPushTokenSilently()
          .then((pushToken) => (pushToken ? registerPushTokenWithServer(pushToken) : undefined))
          .catch(() => undefined);
      }

      return data;
    } catch (error: any) {
      throw error;
    }
  };

  const register = async (email: string, password: string, shareId: string): Promise<AuthResponse> => {
    try {
      console.log('[AuthContext] Registering user with email:', email, 'shareId:', shareId);
      console.log('[AuthContext] API_BASE:', API_BASE);

      const requestBody = JSON.stringify({ email, password, share_id: shareId });

      const res = await fetch(`${API_BASE}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: requestBody,
      });

      console.log('[AuthContext] Registration response status:', res.status);
      console.log('[AuthContext] Response headers:', Object.fromEntries(res.headers.entries()));

      if (!res.ok) {
        let errorData;
        try {
          const text = await res.text();
          console.log('[AuthContext] Error response text:', text);
          errorData = JSON.parse(text);
        } catch (parseError) {
          console.error('[AuthContext] Failed to parse error response:', parseError);
          errorData = { error: `登録に失敗しました (status: ${res.status})` };
        }
        console.error('[AuthContext] Registration error:', errorData);
        throw new Error(errorData.error || '登録に失敗しました');
      }

      // 登録時はトークンが返されない（メール確認が必要）
      const responseText = await res.text();
      console.log('[AuthContext] Response text:', responseText);
      const data: AuthResponse = JSON.parse(responseText);
      console.log('[AuthContext] Registration successful:', data);
      // トークンは保存しない
      return data;
    } catch (error: any) {
      console.error('[AuthContext] Registration exception:', error);
      console.error('[AuthContext] Error type:', error.constructor.name);
      console.error('[AuthContext] Error message:', error.message);
      console.error('[AuthContext] Error stack:', error.stack);
      
      // ネットワークエラーの場合、より詳細なメッセージを提供
      if (error.message.includes('Failed to fetch') || error.message.includes('NetworkError')) {
        throw new Error('サーバーに接続できません。バックエンドサーバーが起動しているか確認してください。');
      }
      
      throw error;
    }
  };

  const logout = async () => {
    try {
      // 認証トークンを消す前に、この端末のプッシュ通知登録を解除する
      await unregisterPushTokenFromServer().catch(() => undefined);
      await Promise.all([
        removeSecureItem(TOKEN_KEY),
        AsyncStorage.removeItem(EMAIL_KEY),
      ]);
    } catch (error) {
      console.error('Failed to logout:', error);
    } finally {
      // 端末からの削除に失敗しても、画面上はログアウト状態にする（ログイン画面なのに
      // 前のアカウントの状態や外観が残ったままにならないようにするため）
      setToken(null);
      setEmail(null);
    }
  };

  useEffect(() => {
    // トークン期限切れ等でAPIが401を返した場合、自動的にログアウトしてログイン画面へ戻す
    setUnauthorizedHandler(() => logout());
    return () => setUnauthorizedHandler(null);
  }, []);

  const changeEmail = async (newEmail: string) => {
    try {
      console.log('[AuthContext] changeEmail called with:', newEmail);
      console.log('[AuthContext] API_BASE:', API_BASE);
      console.log('[AuthContext] token exists:', !!token);
      
      const res = await authenticatedFetch(`${API_BASE}/auth/change-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ new_email: newEmail }),
      });

      console.log('[AuthContext] changeEmail response status:', res.status);
      console.log('[AuthContext] changeEmail response headers:', Object.fromEntries(res.headers.entries()));

      if (!res.ok) {
        let errorData;
        try {
          const text = await res.text();
          console.error('[AuthContext] changeEmail error response text:', text);
          errorData = JSON.parse(text);
        } catch (parseError) {
          console.error('[AuthContext] Failed to parse error response:', parseError);
          errorData = { error: `メールアドレス変更に失敗しました (status: ${res.status})` };
        }
        console.error('[AuthContext] changeEmail error:', errorData);
        throw new Error(errorData.error || 'メールアドレス変更に失敗しました');
      }

      const data = await res.json();
      console.log('[AuthContext] changeEmail success:', data);
      return data;
    } catch (error: any) {
      console.error('[AuthContext] changeEmail exception:', error);
      console.error('[AuthContext] Error type:', error.constructor.name);
      console.error('[AuthContext] Error message:', error.message);
      throw error;
    }
  };

  const authenticatedFetch = async (url: string, options: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(options.headers);
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return fetch(url, {
      ...options,
      headers,
    });
  };

  const updateEmail = async (newEmail: string) => {
    try {
      console.log('[AuthContext] updateEmail called with:', newEmail);
      // メールアドレスをlocalStorageに保存
      await AsyncStorage.setItem(EMAIL_KEY, newEmail);
      setEmail(newEmail);
      console.log('[AuthContext] Email updated to:', newEmail);
    } catch (error) {
      console.error('Failed to update email:', error);
    }
  };

  // 確認メールを再送する。成功時は表示用のメッセージを返し、失敗時は例外を投げる
  const resendVerificationEmail = async (targetEmail: string): Promise<string> => {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/auth/resend-verification`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: targetEmail.trim() }),
      });
    } catch {
      throw new Error('サーバーに接続できません。通信環境を確認して、もう一度お試しください。');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || '確認メールを再送できませんでした');
    }
    return data?.message || '確認メールを再送しました';
  };

  const reloadAuth = async () => {
    await loadAuth();
  };

  // ログイン中のJWTに対応するアカウントのメールアドレスをAPIから取り直して保存する。
  // 確認リンクの応答値をそのまま保存すると、別アカウントでログイン中のブラウザーや、
  // 別端末で先に変更済みの古い保存値を持つブラウザーで、表示がずれるため。
  // 戻り値: 取り直しが不要だった、または保存できたときは true。通信やAPIの失敗で取り直せなかったときは false。
  const refreshEmailFromServer = async (): Promise<boolean> => {
    try {
      const savedToken = await getSecureItemWithMigration(TOKEN_KEY);
      if (!savedToken) return true;
      const res = await fetch(`${API_BASE}/auth/profile`, {
        headers: { Authorization: `Bearer ${savedToken}` },
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (typeof data?.email !== 'string' || !data.email) return false;
      // 取得中にログアウトや別アカウントでのログインがあった場合は、前のセッションのアドレスを書き戻さない
      const currentToken = await getSecureItemWithMigration(TOKEN_KEY);
      if (currentToken !== savedToken) return true;
      await AsyncStorage.setItem(EMAIL_KEY, data.email);
      // アドレスを取得したのと同じセッションのトークンもあわせて反映し、
      // この画面の認証状態（トークンとアドレスの組み合わせ）を保存済みのセッションにそろえる
      setToken(savedToken);
      setEmail(data.email);
      return true;
    } catch (error) {
      console.error('Failed to refresh email:', error);
      return false;
    }
  };

  const value: AuthContextType = {
    token,
    email,
    isLoading,
    isAuthenticated: !!token,
    login,
    register,
    resendVerificationEmail,
    logout,
    changeEmail,
    updateEmail,
    reloadAuth,
    refreshEmailFromServer,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

