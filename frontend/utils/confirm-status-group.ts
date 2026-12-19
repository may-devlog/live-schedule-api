// 使用中のステータスが「キャンセル」の枠に入る、または枠から出るときの確認
import { Alert, Platform } from "react-native";
import { fetchUsage } from "./confirm-delete-option";
import type { StatusKind } from "./status-group";

// 変更してよければtrueを返す。使われていなければ確認せずにtrueを返す
export async function confirmCanceledChange(params: {
  kind: StatusKind;
  label: string;
  toCanceled: boolean;
  isOpen: () => boolean; // 操作を始めた一覧が開いたままか
}): Promise<boolean> {
  const { kind, label, toCanceled, isOpen } = params;
  const usage = await fetchUsage(kind === "live" ? "STATUSES" : "STAY_STATUS", label);
  if (!isOpen()) return false;
  if (!usage) {
    const message = "使用状況を確認できなかったため、変更できません。通信環境を確認して、もう一度お試しください。";
    if (Platform.OS === "web") window.alert(message);
    else Alert.alert("変更できません", message);
    return false;
  }
  if (usage.count === 0) return true;

  const effect =
    kind === "live"
      ? `ライブ${usage.count}件が、ホームや共有ページなどに表示され${toCanceled ? "なくなります" : "るようになります"}。`
      : `宿泊${usage.count}件の期限の通知が、${toCanceled ? "届かなくなります" : "届くようになります"}。`;
  const message = `「${label}」を使っている登録済みの${effect}\n変更してもよろしいですか？`;
  if (Platform.OS === "web") return window.confirm(message);
  return new Promise((resolve) => {
    Alert.alert(
      toCanceled ? "「キャンセル」の枠に入れる" : "「キャンセル」の枠から出す",
      message,
      [
        { text: "キャンセル", style: "cancel", onPress: () => resolve(false) },
        { text: "変更", onPress: () => resolve(isOpen()) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });
}
