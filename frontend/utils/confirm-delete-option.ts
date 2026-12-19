// 選択肢の削除確認。登録済みのデータで使われている選択肢は削除させない
import { Alert, Platform } from "react-native";
import { authenticatedFetch, getApiUrl } from "./api";

export type OptionUsageColumn =
  | "CATEGORIES"
  | "AREAS"
  | "TARGETS"
  | "SELLERS"
  | "STATUSES"
  | "GROUPS"
  | "TRANSPORTATIONS"
  | "STAY_WEBSITE"
  | "STAY_STATUS";

// 各列の選択肢が使われるデータの呼び名
const NOUNS: Record<OptionUsageColumn, string> = {
  CATEGORIES: "ライブ",
  AREAS: "ライブ",
  TARGETS: "ライブ",
  SELLERS: "ライブ",
  STATUSES: "ライブ",
  GROUPS: "ライブ",
  TRANSPORTATIONS: "交通",
  STAY_WEBSITE: "宿泊",
  STAY_STATUS: "宿泊",
};

// hiddenは、countのうち無料プランの制限で本人に表示されていない件数
type OptionUsage = { count: number; hidden: number };

const USAGE_TIMEOUT_MS = 8000;

// 確認できなかった場合はnullを返す
export async function fetchUsage(column: OptionUsageColumn, label: string): Promise<OptionUsage | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), USAGE_TIMEOUT_MS);
    });
    const load = async (): Promise<OptionUsage> => {
      const path = `/option-usage/${column.toLowerCase()}?label=${encodeURIComponent(label)}`;
      const res = await authenticatedFetch(getApiUrl(path));
      if (!res.ok) throw new Error(`status: ${res.status}`);
      const usage = await res.json();
      if (typeof usage?.count !== "number") throw new Error("unexpected response");
      return usage;
    };
    return await Promise.race([load(), timeout]);
  } catch (error) {
    console.error("Failed to check option usage:", error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// 削除できない理由を返す。削除してよい場合はnull
function getBlockedReason(
  column: OptionUsageColumn,
  label: string,
  usage: OptionUsage | null
): string | null {
  if (!usage) {
    return "使用状況を確認できなかったため、削除できません。通信環境を確認して、もう一度お試しください。";
  }
  if (usage.count === 0) return null;

  const noun = NOUNS[column];
  const lines = [
    `「${label}」は、登録済みの${noun}${usage.count}件で使われているため、削除できません。`,
  ];
  if (usage.hidden > 0) {
    lines.push(`このうち${usage.hidden}件は、無料プランでは表示されない過去の${noun}です。`);
  }
  lines.push(`削除するには、先に${noun}側で別の選択肢に変更して保存してください。`);
  return lines.join("\n");
}

// 使用状況を調べ、使われていなければ確認ダイアログを表示する。削除してよければtrueを返す
// 調べている間に一覧が閉じられた場合（isOpenがfalse）は、何も表示せずfalseを返す
export async function confirmDeleteOption(params: {
  column: OptionUsageColumn;
  label: string;
  isSelected: boolean;
  isOpen: () => boolean;
}): Promise<boolean> {
  const { column, label, isSelected, isOpen } = params;
  const usage = await fetchUsage(column, label);
  if (!isOpen()) return false;

  const blockedReason = getBlockedReason(column, label, usage);
  if (blockedReason) {
    if (Platform.OS === "web") window.alert(blockedReason);
    else Alert.alert("削除できません", blockedReason);
    return false;
  }

  const message =
    (isSelected ? "この画面で選択中のため、選択が解除されます。\n" : "") +
    `「${label}」を削除してもよろしいですか？`;
  if (Platform.OS === "web") return window.confirm(message);

  return new Promise((resolve) => {
    Alert.alert(
      "選択肢を削除",
      message,
      [
        { text: "キャンセル", style: "cancel", onPress: () => resolve(false) },
        { text: "削除", style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });
}
