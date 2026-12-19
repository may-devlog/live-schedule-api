// 選択肢の名前の変更。登録済みのデータの値もサーバー側でまとめて書き換える
import { Alert, Platform } from "react-native";
import type { SelectOption } from "../types/select-option";
import { findRemovedLabels } from "../types/select-option";
import { authenticatedFetch, getApiUrl } from "./api";
import type { OptionUsageColumn } from "./confirm-delete-option";
import { notifySaveError, throwIfConflict } from "./option-save-error";

function notify(title: string, message: string) {
  if (Platform.OS === "web") window.alert(message);
  else Alert.alert(title, message);
}

function confirmMerge(from: string, to: string): Promise<boolean> {
  const message =
    `「${to}」は既にあります。「${from}」を使っている登録済みのデータも「${to}」に変わり、` +
    "元の区別には戻せません。\n1つにまとめてもよろしいですか？";
  if (Platform.OS === "web") return Promise.resolve(window.confirm(message));
  return new Promise((resolve) => {
    Alert.alert(
      "選択肢をまとめる",
      message,
      [
        { text: "キャンセル", style: "cancel", onPress: () => resolve(false) },
        { text: "まとめる", style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });
}

// 変更できたらtrueを返す。optionsには変更後の一覧を渡す（データと同時に保存される）
export async function renameOption(params: {
  column: OptionUsageColumn;
  from: string;
  to: string;
  options: SelectOption[];
  previous: SelectOption[]; // 画面が変更前に持っていた保存済みの一覧
  isMerge: boolean; // 変更後の名前の選択肢が既にあり、1つにまとめる場合
}): Promise<boolean> {
  const { column, from, to, options, previous, isMerge } = params;
  if (column === "TARGETS" && to.includes(",")) {
    notify("名前を変更できません", "名前に「,」は使えません。");
    return false;
  }
  if (isMerge && !(await confirmMerge(from, to))) return false;

  try {
    const res = await authenticatedFetch(getApiUrl(`/option-rename/${column.toLowerCase()}`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from, to, options, removed: findRemovedLabels(previous, options) }),
    });
    await throwIfConflict(res);
    if (!res.ok) throw new Error(`status: ${res.status}`);
    return true;
  } catch (error) {
    console.error("Failed to rename option:", error);
    notifySaveError(
      error,
      "名前を変更できませんでした。通信環境を確認して、もう一度お試しください。"
    );
    return false;
  }
}
