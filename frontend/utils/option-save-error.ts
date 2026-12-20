// 選択肢の保存・名前の変更に失敗したときのエラー
import { Alert, Platform } from "react-native";

const CONFLICT_MESSAGES: Record<string, string> = {
  options_changed:
    "ほかの端末や画面で選択肢が変更されています。この画面を開き直してから、もう一度お試しください。",
  option_in_use: "削除しようとした選択肢が、登録済みのデータで使われているため、保存できませんでした。",
};

// 利用者にそのまま見せられるメッセージを持つエラー
export class OptionConflictError extends Error {
  readonly userMessage: string;
  constructor(userMessage: string) {
    super(userMessage);
    this.userMessage = userMessage;
  }
}

// サーバーが409を返した場合は、その理由を表すエラーを投げる
export async function throwIfConflict(res: Response): Promise<void> {
  if (res.status !== 409) return;
  const body = await res.json().catch(() => null);
  throw new OptionConflictError(CONFLICT_MESSAGES[body?.error] ?? CONFLICT_MESSAGES.options_changed);
}

export function notifySaveError(
  error: unknown,
  fallback = "選択肢の保存に失敗しました。もう一度お試しください。"
): void {
  const message = (error as Partial<OptionConflictError> | null)?.userMessage ?? fallback;
  if (Platform.OS === "web") window.alert(message);
  else Alert.alert("エラー", message);
}
