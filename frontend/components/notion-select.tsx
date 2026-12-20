// Notion風のSelectコンポーネント（項目追加・色設定機能付き）
import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  Modal,
  TextInput,
  StyleSheet,
  ScrollView,
  Alert,
  Platform,
  ActivityIndicator,
} from "react-native";
import { NotionTag } from "./notion-tag";
import { ColorPicker } from "./color-picker";
import type { SelectOption, StatusGroup } from "../types/select-option";
import { appendOption, editOption, findMissingDefaults, moveOption, sortByOrder } from "../types/select-option";
import { sortByKanaOrder } from "../utils/kana-reading";
import { confirmDeleteOption, type OptionUsageColumn } from "../utils/confirm-delete-option";
import { renameOption } from "../utils/rename-option";
import { notifySaveError } from "../utils/option-save-error";
import { confirmCanceledChange } from "../utils/confirm-status-group";
import {
  getStatusGroup,
  getStatusGroups,
  isCanceledLabel,
  normalizeStatusOptions,
  STATUS_GROUP_LABELS,
  type StatusKind,
} from "../utils/status-group";
// 動的インポートで循環依存を回避
type SaveFunction = (key: string, options: SelectOption[], previous: SelectOption[], sortOrder?: string) => Promise<void>;
type LoadSortOrderFunction = (key: string) => Promise<string>;
type SaveSortOrderFunction = (key: string, sortOrder: string) => Promise<void>;
let saveSelectOptions: SaveFunction | null = null;
let saveStaySelectOptions: SaveFunction | null = null;
let loadSelectOptionsSortOrder: LoadSortOrderFunction | null = null;
let saveSelectOptionsSortOrder: SaveSortOrderFunction | null = null;
let loadStaySelectOptionsSortOrder: LoadSortOrderFunction | null = null;
let saveStaySelectOptionsSortOrder: SaveSortOrderFunction | null = null;

const loadSaveFunctions = async (): Promise<{
  saveSelectOptions: SaveFunction | null;
  saveStaySelectOptions: SaveFunction | null;
  loadSelectOptionsSortOrder: LoadSortOrderFunction | null;
  saveSelectOptionsSortOrder: SaveSortOrderFunction | null;
  loadStaySelectOptionsSortOrder: LoadSortOrderFunction | null;
  saveStaySelectOptionsSortOrder: SaveSortOrderFunction | null;
}> => {
  if (!saveSelectOptions || !saveStaySelectOptions || !loadSelectOptionsSortOrder || !saveSelectOptionsSortOrder || !loadStaySelectOptionsSortOrder || !saveStaySelectOptionsSortOrder) {
    try {
      const module = await import("../utils/select-options-storage");
      saveSelectOptions = module.saveSelectOptions;
      saveStaySelectOptions = module.saveStaySelectOptions;
      loadSelectOptionsSortOrder = module.loadSelectOptionsSortOrder;
      saveSelectOptionsSortOrder = module.saveSelectOptionsSortOrder;
      loadStaySelectOptionsSortOrder = module.loadStaySelectOptionsSortOrder;
      saveStaySelectOptionsSortOrder = module.saveStaySelectOptionsSortOrder;
    } catch (e) {
      console.error("[NotionSelect] Error loading save functions:", e);
    }
  }
  return { saveSelectOptions, saveStaySelectOptions, loadSelectOptionsSortOrder, saveSelectOptionsSortOrder, loadStaySelectOptionsSortOrder, saveStaySelectOptionsSortOrder };
};

// 色の決定ロジックを関数に変更してモジュール読み込み時の実行を回避
function getDefaultColorForLabel(
  label: string,
  isPrefecture: boolean = false,
  isCategory: boolean = false,
  stayOptionType?: "WEBSITE" | "STATUS"
): string {
  const DEFAULT_COLORS = [
    "#FEE2E2", // red (薄い赤)
    "#FEF3C7", // amber (薄い黄色)
    "#D1FAE5", // emerald (薄い緑)
    "#DBEAFE", // blue (薄い青)
    "#E9D5FF", // violet (薄い紫)
    "#FCE7F3", // pink (薄いピンク)
    "#E5E7EB", // gray (薄いグレー)
    "#FED7AA", // orange (薄いオレンジ)
    "#ECFCCB", // lime (薄いライム)
    "#CCFBF1", // teal (薄いティール)
    "#E0E7FF", // indigo (薄いインディゴ)
    "#F3E8FF", // purple (薄いパープル)
  ];

  // ステータス用の固定カラー（ライブ予定・宿泊で共通）
  const STATUS_COLORS: Record<string, string> = {
    Canceled: "#E5E7EB", // gray
    Keep: "#BFDBFE",     // blue
    Done: "#D1FAE5",     // green
    // Pending は既存の色ロジックのまま
  };

  const PREFECTURE_REGIONS: Record<string, string> = {
    "北海道": "北海道",
    "青森": "東北", "岩手": "東北", "宮城": "東北", "秋田": "東北", "山形": "東北", "福島": "東北",
    "茨城": "関東", "栃木": "関東", "群馬": "関東", "埼玉": "関東", "千葉": "関東", "東京": "関東", "神奈川": "関東",
    "新潟": "甲信越", "富山": "甲信越", "石川": "甲信越", "福井": "甲信越", "山梨": "甲信越", "長野": "甲信越",
    "岐阜": "東海", "静岡": "東海", "愛知": "東海", "三重": "東海",
    "滋賀": "近畿", "京都": "近畿", "大阪": "近畿", "兵庫": "近畿", "奈良": "近畿", "和歌山": "近畿",
    "鳥取": "中国", "島根": "中国", "岡山": "中国", "広島": "中国", "山口": "中国",
    "徳島": "四国", "香川": "四国", "愛媛": "四国", "高知": "四国",
    "福岡": "九州", "佐賀": "九州", "長崎": "九州", "熊本": "九州", "大分": "九州", "宮崎": "九州", "鹿児島": "九州", "沖縄": "九州",
  };

  const REGION_COLORS: Record<string, string> = {
    "北海道": "#DBEAFE", "東北": "#E9D5FF", "関東": "#FCA5A5", "甲信越": "#FED7AA",
    "東海": "#86EFAC", "近畿": "#FEF3C7", "中国": "#CCFBF1", "四国": "#ECFCCB", "九州": "#FCE7F3",
  };

  const CATEGORY_COLORS: Record<string, string> = {
    "ワンマン": "#FED7AA", "フェス": "#FEE2E2", "イベント": "#D1FAE5", "舞台": "#E9D5FF", "その他": "#E5E7EB",
  };

  // ステータス名に対しては固定色を優先的に適用（ライブ予定・宿泊で共通）
  // stayOptionType="STATUS"の場合、またはステータス名の場合に適用
  if (stayOptionType === "STATUS" || STATUS_COLORS[label]) {
    if (STATUS_COLORS[label]) {
      return STATUS_COLORS[label];
    }
  }

  if (isPrefecture) {
    const region = PREFECTURE_REGIONS[label];
    if (region && REGION_COLORS[region]) {
      return REGION_COLORS[region];
    }
  }
  
  if (isCategory) {
    if (CATEGORY_COLORS[label]) {
      return CATEGORY_COLORS[label];
    }
  }
  
  // ハッシュベースで色を決定
  const hash = label.split("").reduce((acc, char) => {
    return char.charCodeAt(0) + ((acc << 5) - acc);
  }, 0);
  return DEFAULT_COLORS[Math.abs(hash) % DEFAULT_COLORS.length];
}

type NotionSelectProps = {
  label: string;
  value?: string | null;
  options: SelectOption[];
  onValueChange: (value: string | null) => void;
  // 保存できたかを返す。savedがtrueのときはサーバーに保存済みなので、画面の一覧にだけ反映する
  onOptionsChange?: (options: SelectOption[], saved?: boolean) => Promise<boolean>;
  placeholder?: string;
  required?: boolean;
  isPrefecture?: boolean; // 都道府県選択肢かどうか
  isCategory?: boolean; // カテゴリ選択肢かどうか
  isTransportation?: boolean; // 交通手段選択肢かどうか（背景色を統一で薄いグレーに）
  optionType?: "CATEGORIES" | "AREAS" | "TARGETS" | "SELLERS" | "STATUSES" | "TRANSPORTATIONS" | "GROUPS"; // 選択肢タイプ（並び替え機能用）
  stayOptionType?: "WEBSITE" | "STATUS"; // Stay用選択肢タイプ（並び替え機能用）
  defaultOptions?: SelectOption[]; // デフォルトの選択肢（復元ボタン用）。optionsの読み込み完了後に渡すこと
};

export function NotionSelect({
  label,
  value,
  options: optionsProp,
  onValueChange,
  onOptionsChange: onOptionsChangeProp,
  placeholder = "選択してください",
  required = false,
  isPrefecture = false,
  isCategory = false,
  isTransportation = false,
  optionType,
  stayOptionType,
  defaultOptions,
}: NotionSelectProps) {
  // ステータスの場合のみ、選択肢を枠（保留・予約済みなど）に分けて扱う
  const statusKind: StatusKind | null =
    optionType === "STATUSES" ? "live" : stayOptionType === "STATUS" ? "stay" : null;
  const options = useMemo(
    () =>
      statusKind && Array.isArray(optionsProp)
        ? normalizeStatusOptions(optionsProp, statusKind)
        : optionsProp,
    [optionsProp, statusKind]
  );
  const onOptionsChange =
    onOptionsChangeProp && statusKind
      ? (updated: SelectOption[], saved?: boolean) =>
          onOptionsChangeProp(normalizeStatusOptions(updated, statusKind), saved)
      : onOptionsChangeProp;
  const [formGroup, setFormGroup] = useState<StatusGroup | null>(null); // 追加・編集フォームで選んだ枠
  const [modalVisible, setModalVisible] = useState(false);
  const [newOptionText, setNewOptionText] = useState("");
  const [isKanaOrder, setIsKanaOrder] = useState(false); // 五十音順かどうか
  const [displayedOptions, setDisplayedOptions] = useState<SelectOption[]>(() => {
    // 安全に初期化
    try {
      return Array.isArray(options) ? options : [];
    } catch (e) {
      console.error("[NotionSelect] Error initializing displayedOptions:", e);
      return [];
    }
  });
  const [isSaving, setIsSaving] = useState(false);
  const [isLoadingSortOrder, setIsLoadingSortOrder] = useState(true);
  const [isSortingKana, setIsSortingKana] = useState(false);
  // カテゴリの場合はデフォルト色を取得、それ以外は空文字列から取得
  // Transportationの場合はデフォルトで薄いグレー
  // 初期化エラーを避けるため、初期色は常にデフォルト値を使用
  // 実際にオプションを作成する時にのみgetDefaultColorForLabelを呼び出す
  const [newOptionColor, setNewOptionColor] = useState<string>("#E5E7EB");
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [editingLabel, setEditingLabel] = useState<string | null>(null); // 編集中の選択肢

  const [isRenaming, setIsRenaming] = useState(false); // 名前の変更を保存中か
  const [checkingLabel, setCheckingLabel] = useState<string | null>(null); // 使用状況を確認中の選択肢
  // 使用状況の確認（通信）を待つ間に変わった内容を、削除時に反映するための最新値
  const latest = useRef({ options, value, modalVisible });
  useEffect(() => {
    latest.current = { options, value, modalVisible };
  }, [options, value, modalVisible]);
  // 一覧を開くたびに変わる番号。通信中に開き直された一覧に、前の操作の続きを出さないために使う
  const openCount = useRef(0);
  useEffect(() => {
    if (modalVisible) openCount.current += 1;
  }, [modalVisible]);
  const trackOpen = () => {
    const opened = openCount.current;
    return () => latest.current.modalVisible && openCount.current === opened;
  };
  // 通信の結果を待つ間は、同じ一覧を書き換える操作を受け付けない
  const busy = isRenaming || isSaving || checkingLabel !== null;

  // この名前を使うデータの中止の扱いが変わる場合に、影響を確認する。変わらなければtrueを返す
  const confirmCanceled = async (name: string, toCanceled: boolean): Promise<boolean> => {
    if (!statusKind || isCanceledLabel(name, options, statusKind) === toCanceled) return true;
    setIsRenaming(true);
    const confirmed = await confirmCanceledChange({
      kind: statusKind,
      label: name,
      toCanceled,
      isOpen: trackOpen(),
    });
    setIsRenaming(false);
    return confirmed;
  };

  // 一覧を保存し、できたかを返す
  const saveOptions = async (updated: SelectOption[]): Promise<boolean> => {
    if (!onOptionsChange) return false;
    setIsSaving(true);
    try {
      return await onOptionsChange(updated);
    } finally {
      setIsSaving(false);
    }
  };

  // optionsが変更されたとき、または五十音順/カスタム順が切り替わったときにdisplayedOptionsを更新
  useEffect(() => {
    let cancelled = false;
    try {
      if (!Array.isArray(options) || options.length === 0) {
        setDisplayedOptions([]);
        setIsSortingKana(false);
        return;
      }
      if (isKanaOrder) {
        setIsSortingKana(true);
        sortByKanaOrder(options).then((sorted) => {
          if (!cancelled) {
            setDisplayedOptions(sorted);
            setIsSortingKana(false);
          }
        });
      } else {
        // 通信中に五十音順→カスタム順へ切り替えられた場合、進行中のPromiseは
        // cancelledとなりその.then()内のsetIsSortingKana(false)は実行されない
        // ため、ここで確実に解除しておく（スピナーが残り続けるのを防ぐ）
        setIsSortingKana(false);
        setDisplayedOptions(sortByOrder(options));
      }
    } catch (e) {
      console.error("[NotionSelect] Error sorting options:", e);
      setDisplayedOptions(Array.isArray(options) ? options : []);
      setIsSortingKana(false);
    }
    return () => {
      cancelled = true;
    };
  }, [isKanaOrder, options]);

  // 並び順の設定を読み込む
  // optionType（ライブ予定側）とstayOptionType（宿泊側）はストレージキーの体系が異なるため、
  // 対応する読み込み関数を別々に呼び出す（宿泊側をライブ予定側のエンドポイントに誤送信しないため）
  useEffect(() => {
    if (optionType) {
      loadSaveFunctions().then(({ loadSelectOptionsSortOrder }) => {
        if (loadSelectOptionsSortOrder) {
          loadSelectOptionsSortOrder(optionType).then((sortOrder) => {
            setIsKanaOrder(sortOrder === 'kana');
            setIsLoadingSortOrder(false);
          }).catch(() => {
            setIsKanaOrder(false);
            setIsLoadingSortOrder(false);
          });
        } else {
          setIsLoadingSortOrder(false);
        }
      });
    } else if (stayOptionType) {
      loadSaveFunctions().then(({ loadStaySelectOptionsSortOrder }) => {
        if (loadStaySelectOptionsSortOrder) {
          loadStaySelectOptionsSortOrder(stayOptionType).then((sortOrder) => {
            setIsKanaOrder(sortOrder === 'kana');
            setIsLoadingSortOrder(false);
          }).catch(() => {
            setIsKanaOrder(false);
            setIsLoadingSortOrder(false);
          });
        } else {
          setIsLoadingSortOrder(false);
        }
      });
    } else {
      setIsLoadingSortOrder(false);
    }
  }, [optionType, stayOptionType]);

  const handleSelect = (optionLabel: string) => {
    onValueChange(optionLabel);
    setModalVisible(false);
  };

  const handleAddNewOption = async () => {
    if (newOptionText.trim() && onOptionsChange && !busy) {
      // 同じラベルの選択肢が既に存在する場合は追加しない（重複防止）
      if (options.some((opt) => opt.label === newOptionText.trim())) {
        Alert.alert("エラー", "同じ名前の選択肢が既に存在します");
        return;
      }
      
      const newOption: SelectOption = {
        label: newOptionText.trim(),
        // 都道府県の場合はデフォルト色を取得するが、ユーザーが選択した色を使用可能
        // カテゴリ、Transportation、その他もユーザーが選択した色を使用
        color: newOptionColor,
        ...(statusKind && { group: formGroup ?? getStatusGroups(statusKind)[0] }),
      };

      // 一覧に無い名前でも登録済みのデータで使われていることがあるため、中止の扱いが変わる場合は確認する
      if (!(await confirmCanceled(newOption.label, newOption.group === "canceled"))) return;
      const isOpen = trackOpen();
      if (!(await saveOptions(appendOption(options, newOption)))) return; // 最後に追加
      if (!isOpen()) {
        // 保存中に別の値を選んだり閉じたりした場合は、その操作を優先する
        setNewOptionText((text) => (text.trim() === newOption.label ? "" : text));
        return;
      }
      onValueChange(newOption.label);
      setNewOptionText("");
      setFormGroup(null);
      // カテゴリの場合はデフォルト色を取得、それ以外は空文字列から取得
      const defaultColor = isCategory
        ? getDefaultColorForLabel("", false, true)
        : getDefaultColorForLabel("", isPrefecture, false);
      setNewOptionColor(defaultColor);
      setModalVisible(false);
    }
  };

  const handleEditOption = (option: SelectOption) => {
    if (busy) return;
    setEditingLabel(option.label);
    setFormGroup(statusKind ? getStatusGroup(option, statusKind) : null);
    setNewOptionText(option.label);
    // 既存の色がある場合はそれを使用、ない場合はデフォルト色を取得
    const existingColor = option.color;
    if (existingColor) {
      setNewOptionColor(existingColor);
    } else {
      // カテゴリの場合はカテゴリ用のデフォルト色、それ以外は通常のデフォルト色
      const defaultColor = isCategory
        ? getDefaultColorForLabel(option.label, false, true)
        : getDefaultColorForLabel(option.label, isPrefecture, false);
      setNewOptionColor(defaultColor);
    }
    setShowColorPicker(false);
  };

  // 使用状況の確認や名前の変更で、サーバーに伝える列の種類
  const usageColumn: OptionUsageColumn | undefined = stayOptionType
    ? `STAY_${stayOptionType}`
    : optionType;

  const handleUpdateOption = async () => {
    const newLabel = newOptionText.trim();
    if (editingLabel === null || !newLabel || !onOptionsChange || busy) return;
    const oldLabel = editingLabel;
    const editing = options.find((opt) => opt.label === oldLabel);
    if (!editing) {
      setEditingLabel(null); // 編集中に一覧から無くなった
      return;
    }
    const updatedOptions = editOption(options, oldLabel, newLabel, newOptionColor, formGroup ?? undefined);

    // 「キャンセル」の枠に入る、または枠から出る場合は、使用中のデータへの影響を確認する
    if (statusKind) {
      const updated = updatedOptions.find((opt) => opt.label === newLabel);
      const toCanceled = updated?.group === "canceled";
      // 変更後の名前が一覧に無くても、登録済みのデータで使われていることがあるため、両方の名前を調べる
      // 空白だけが違う値も変更の対象になるため、空白を除いた名前も調べる
      for (const usedLabel of new Set([oldLabel, newLabel, oldLabel.trim()])) {
        // 別の選択肢と完全に一致する値や、名前を変えない場合の値は、変更後の一覧から判断する
        const isEdited =
          usedLabel === oldLabel ||
          usedLabel === newLabel ||
          (newLabel !== oldLabel && !options.some((opt) => opt.label === usedLabel));
        const after = isEdited ? toCanceled : isCanceledLabel(usedLabel, updatedOptions, statusKind);
        if (!(await confirmCanceled(usedLabel, after))) return;
      }
    }

    // 名前が変わる場合は、登録済みのデータも合わせて変更する
    const isRename = newLabel !== oldLabel && usageColumn !== undefined;
    if (isRename) {
      setIsRenaming(true);
      const renamed = await renameOption({
        column: usageColumn,
        from: oldLabel,
        to: newLabel,
        options: updatedOptions,
        previous: options,
        isMerge: options.some((opt) => opt.label === newLabel),
      });
      setIsRenaming(false);
      if (!renamed) return;
    }

    if (isRename) {
      await onOptionsChange(updatedOptions, true); // 名前の変更では一覧も保存済み
    } else if (!(await saveOptions(updatedOptions))) {
      return;
    }
    if (latest.current.value === oldLabel) {
      onValueChange(newLabel);
    }
    setEditingLabel(null);
    setFormGroup(null);
    setNewOptionText("");
    // カテゴリの場合はデフォルト色を取得、それ以外は空文字列から取得
    // Transportationの場合はデフォルトで薄いグレー
    const defaultColor = isCategory
      ? getDefaultColorForLabel("", false, true)
      : isTransportation
      ? "#E5E7EB" // 薄いグレー（デフォルト）
      : getDefaultColorForLabel("", isPrefecture, false);
    setNewOptionColor(defaultColor);
  };

  const handleDeleteOption = async (label: string) => {
    // 都道府県は削除不可
    if (isPrefecture || !onOptionsChange || busy) return;
    if (!usageColumn) return;

    setCheckingLabel(label);
    const confirmed = await confirmDeleteOption({
      column: usageColumn,
      label,
      isSelected: value === label,
      isOpen: trackOpen(),
    });
    setCheckingLabel(null);
    if (!confirmed) return;

    if (!(await saveOptions(latest.current.options.filter((opt) => opt.label !== label)))) return;
    if (latest.current.value === label) {
      onValueChange(null);
    }
  };

  // 削除などで無くなったデフォルトの選択肢（同じ名前のものがあれば復元対象にしない）
  const missingDefaults =
    onOptionsChange && defaultOptions ? findMissingDefaults(options, defaultOptions) : [];

  const handleRestoreDefaults = () => {
    if (missingDefaults.length === 0 || !onOptionsChange || busy) return;
    const title = "デフォルト選択肢を復元";
    const names = missingDefaults.map((opt) => `「${opt.label}」`).join("");
    const message = `${names}を追加します。今ある選択肢や並び順は変わりません。`;
    const restore = async () => {
      if (statusKind) {
        for (const opt of missingDefaults) {
          const toCanceled = getStatusGroup(opt, statusKind) === "canceled";
          if (!(await confirmCanceled(opt.label, toCanceled))) return;
        }
      }
      await saveOptions(missingDefaults.reduce(appendOption, options));
    };

    if (Platform.OS === "web") {
      if (window.confirm(`${title}\n\n${message}`)) void restore();
    } else {
      Alert.alert(title, message, [
        { text: "キャンセル", style: "cancel" },
        { text: "復元", onPress: () => void restore() },
      ]);
    }
  };

  const handleClear = () => {
    onValueChange(null);
  };

  // 五十音順の切り替えハンドラー
  // optionType（ライブ予定側）とstayOptionType（宿泊側）はストレージキーの体系が異なるため、
  // 対応する保存関数を別々に呼び出す（宿泊側をライブ予定側のエンドポイントに誤送信しないため）
  const handleToggleKanaOrder = async () => {
    const newKanaOrder = !isKanaOrder;
    setIsKanaOrder(newKanaOrder);
    const { saveSelectOptionsSortOrder, saveStaySelectOptionsSortOrder } = await loadSaveFunctions();
    const sortOrderValue = newKanaOrder ? 'kana' : 'custom';
    try {
      if (optionType && saveSelectOptionsSortOrder) {
        await saveSelectOptionsSortOrder(optionType, sortOrderValue);
      } else if (stayOptionType && saveStaySelectOptionsSortOrder) {
        await saveStaySelectOptionsSortOrder(stayOptionType, sortOrderValue);
      }
    } catch (error) {
      console.error("Failed to save sort order:", error);
    }
  };

  // 並び替えボタンのハンドラー
  const handleMoveUp = (option: SelectOption) => {
    if (!onOptionsChange || busy) return;
    const updatedOptions = moveOption(options, option.label, -1);
    if (!updatedOptions) return;
    void saveOptions(updatedOptions);
  };

  const handleMoveDown = (option: SelectOption) => {
    if (!onOptionsChange || busy) return;
    const updatedOptions = moveOption(options, option.label, 1);
    if (!updatedOptions) return;
    void saveOptions(updatedOptions);
  };

  // 保存ボタンのハンドラー
  const handleSaveOrder = async () => {
    if ((!optionType && !stayOptionType) || !onOptionsChange || busy) return;
    try {
      setIsSaving(true);
      // 動的インポートで関数を読み込む
      const { saveSelectOptions: saveSelect, saveStaySelectOptions: saveStay } = await loadSaveFunctions();
      
      // displayedOptionsの順序に基づいてoptionsを更新
      const updatedOptions = displayedOptions.map((opt, index) => {
        const originalOpt = options.find((o) => o.label === opt.label);
        return {
          ...originalOpt || opt,
          order: index,
        };
      });
      const sortOrder = isKanaOrder ? 'kana' : 'custom';
      if (stayOptionType && saveStay) {
        await saveStay(stayOptionType, updatedOptions, options);
      } else if (optionType && saveSelect) {
        await saveSelect(optionType, updatedOptions, options, sortOrder);
      }
      await onOptionsChange(updatedOptions, true);
      Alert.alert("保存完了", "並び順を保存しました");
    } catch (error) {
      console.error("Failed to save order:", error);
      notifySaveError(error, "並び順の保存に失敗しました");
    } finally {
      setIsSaving(false);
    }
  };

  // 一覧の区切り。ステータスは枠ごと、それ以外は区切らない
  const sections: { group: StatusGroup | null; options: SelectOption[] }[] = statusKind
    ? getStatusGroups(statusKind).map((group) => ({
        group,
        options: displayedOptions.filter((opt) => opt.group === group),
      }))
    : [{ group: null, options: displayedOptions }];

  // 追加・編集フォームの枠の選択欄
  const groupPicker = statusKind && (
    <View style={styles.groupPicker}>
      {getStatusGroups(statusKind).map((group) => {
        const selected = group === (formGroup ?? getStatusGroups(statusKind)[0]);
        return (
          <TouchableOpacity
            key={group}
            style={[styles.groupChip, selected && styles.groupChipSelected]}
            onPress={() => setFormGroup(group)}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
          >
            <Text style={[styles.groupChipText, selected && styles.groupChipTextSelected]}>
              {STATUS_GROUP_LABELS[group]}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );

  // 選択肢の追加・編集フォーム
  const optionForm =
            editingLabel !== null ? (
              <View style={styles.editOptionContainer}>
                <Text style={styles.sectionTitle}>選択肢を編集</Text>
                {groupPicker}
                <TextInput
                  style={styles.addOptionInput}
                  value={newOptionText}
                  onChangeText={setNewOptionText}
                  placeholder="選択肢名"
                  placeholderTextColor="#9b9a97"
                  onFocus={(e) => {
                    // フォーカス時にイベント伝播を停止
                    if (e && e.nativeEvent) {
                      e.stopPropagation();
                    }
                  }}
                  onTouchStart={(e) => {
                    // タッチ開始時にイベント伝播を停止
                    if (e && e.nativeEvent) {
                      e.stopPropagation();
                    }
                  }}
                />
                <View
                  onTouchStart={(e) => {
                    // ColorPickerのタッチでモーダルが閉じないようにする
                    if (e && e.nativeEvent) {
                      e.stopPropagation();
                    }
                  }}
                >
                  <ColorPicker
                    value={newOptionColor}
                    onValueChange={setNewOptionColor}
                    label="色"
                    inline={true}
                  />
                </View>
                {isPrefecture && (
                  <Text style={styles.infoText}>
                    都道府県の色をカスタマイズできます（地方ごとのデフォルト色が設定されています）
                  </Text>
                )}
                {isCategory && (
                  <Text style={styles.infoText}>
                    カテゴリの色をカスタマイズできます（デフォルト色が設定されています）
                  </Text>
                )}
                <View style={styles.editActions}>
                  <TouchableOpacity
                    style={[
                      styles.updateButton,
                      (!newOptionText.trim() || busy) && styles.updateButtonDisabled,
                    ]}
                    onPress={(e) => {
                      // 更新ボタンのクリックでモーダルが閉じないようにする
                      if (e && e.nativeEvent) {
                        e.stopPropagation();
                      }
                      handleUpdateOption();
                    }}
                    disabled={!newOptionText.trim() || busy}
                  >
                    <Text style={styles.updateButtonText}>{isRenaming ? "更新中..." : "更新"}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.cancelButton}
                    onPress={(e) => {
                      // キャンセルボタンのクリックでモーダルが閉じないようにする
                      if (e && e.nativeEvent) {
                        e.stopPropagation();
                      }
                      setEditingLabel(null);
                      setFormGroup(null);
                      setNewOptionText("");
                      // カテゴリの場合はデフォルト色を取得、それ以外は空文字列から取得
                      // Transportationの場合はデフォルトで薄いグレー
                      const defaultColor = isCategory
                        ? getDefaultColorForLabel("", false, true)
                        : isTransportation
                        ? "#E5E7EB" // 薄いグレー（デフォルト）
                        : getDefaultColorForLabel("", isPrefecture, false);
                      setNewOptionColor(defaultColor);
                    }}
                  >
                    <Text style={styles.cancelButtonText}>キャンセル</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              onOptionsChange && (
                <View style={styles.addOptionContainer}>
                  <Text style={styles.sectionTitle}>新しい選択肢を追加</Text>
                  {groupPicker}
                  <TextInput
                    style={styles.addOptionInput}
                    value={newOptionText}
                    onChangeText={setNewOptionText}
                    placeholder="選択肢名"
                    placeholderTextColor="#9b9a97"
                    onFocus={(e) => {
                      // フォーカス時にイベント伝播を停止
                      if (e && e.nativeEvent) {
                        e.stopPropagation();
                      }
                    }}
                    onTouchStart={(e) => {
                      // タッチ開始時にイベント伝播を停止
                      if (e && e.nativeEvent) {
                        e.stopPropagation();
                      }
                    }}
                  />
                  <View
                    onTouchStart={(e) => {
                      // ColorPickerのタッチでモーダルが閉じないようにする
                      if (e && e.nativeEvent) {
                        e.stopPropagation();
                      }
                    }}
                  >
                    <ColorPicker
                      value={newOptionColor}
                      onValueChange={setNewOptionColor}
                      label="色"
                    />
                  </View>
                <TouchableOpacity
                    style={[
                      styles.addButton,
                      (!newOptionText.trim() || busy) && styles.addButtonDisabled,
                    ]}
                    onPress={(e) => {
                      // 追加ボタンのクリックでモーダルが閉じないようにする
                      if (e && e.nativeEvent) {
                        e.stopPropagation();
                      }
                      handleAddNewOption();
                    }}
                    disabled={!newOptionText.trim() || busy}
                  >
                    <Text style={styles.addButtonText}>追加</Text>
                  </TouchableOpacity>
                  {missingDefaults.length > 0 && (
                    <TouchableOpacity
                      style={styles.restoreButton}
                      onPress={handleRestoreDefaults}
                    >
                      <Text style={styles.restoreButtonText}>デフォルト選択肢を復元</Text>
                    </TouchableOpacity>
                  )}
                </View>
              )
            );

  const selectedOption = displayedOptions.find((opt) => opt.label === value);

  return (
    <View style={styles.container}>
      <Text style={styles.label}>
        {label}
        {required && <Text style={styles.required}> *</Text>}
      </Text>
      <TouchableOpacity
        style={styles.selectButton}
        onPress={() => setModalVisible(true)}
      >
        {selectedOption ? (
          <View style={styles.selectedValueContainer}>
            <NotionTag
              label={selectedOption.label}
              color={selectedOption.color || getDefaultColorForLabel(
                selectedOption.label,
                isPrefecture,
                isCategory,
                stayOptionType
              )}
            />
          </View>
        ) : (
          <Text style={[styles.selectText, styles.placeholder]}>
            {placeholder}
          </Text>
        )}
        <Text style={styles.arrow}>▼</Text>
      </TouchableOpacity>

      <Modal
        visible={modalVisible}
        transparent={true}
        animationType="fade"
        onRequestClose={() => setModalVisible(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setModalVisible(false)}
        >
          <View
            style={styles.modalContent}
            onStartShouldSetResponder={() => true}
            onResponderTerminationRequest={() => false}
            onTouchStart={(e) => {
              // モーダルコンテンツ内のタッチでモーダルが閉じないようにする
              if (e && e.nativeEvent) {
                e.stopPropagation();
              }
            }}
            onTouchEnd={(e) => {
              // モーダルコンテンツ内のタッチでモーダルが閉じないようにする
              if (e && e.nativeEvent) {
                e.stopPropagation();
              }
            }}
            onClick={(e) => {
              // Web環境でのクリックイベント伝播を防止
              if (e) {
                e.stopPropagation();
              }
            }}
          >
            <Text style={styles.modalTitle}>{label}</Text>
            
            {/* 並び替え設定（optionTypeまたはstayOptionTypeが指定されている場合のみ表示） */}
            {(optionType || stayOptionType) && onOptionsChange && (
              <View style={styles.sortContainer}>
                <View style={styles.sortToggle}>
                  <TouchableOpacity
                    style={styles.checkbox}
                    onPress={handleToggleKanaOrder}
                    disabled={isLoadingSortOrder}
                  >
                    <Text style={styles.checkboxText}>
                      {isKanaOrder ? "☑" : "☐"} 五十音順
                    </Text>
                  </TouchableOpacity>
                  {!isKanaOrder && (
                    <TouchableOpacity
                      style={styles.saveButton}
                      onPress={handleSaveOrder}
                      disabled={busy}
                    >
                      <Text style={styles.saveButtonText}>
                        {isSaving ? "保存中..." : "保存"}
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              </View>
            )}
            
            {isSortingKana && (
              <View style={styles.kanaSortingRow}>
                <ActivityIndicator size="small" color="#37352f" />
                <Text style={styles.kanaSortingText}>並び替え中...</Text>
              </View>
            )}
            {/* ステータスは枠を見渡せるよう、一覧とフォームをまとめてスクロールさせる */}
            <ScrollView
              style={statusKind ? styles.statusList : styles.optionsList}
              keyboardShouldPersistTaps={statusKind ? "handled" : undefined}
            >
              {!(statusKind && editingLabel !== null) && sections.map((section) => (
                <View
                  key={section.group ?? "all"}
                  style={section.group && styles.groupSection}
                >
                  {section.group && (
                    <Text style={styles.groupTitle}>{STATUS_GROUP_LABELS[section.group]}</Text>
                  )}
                  {section.group && section.options.length === 0 && (
                    <Text style={styles.groupEmpty}>選択肢がありません</Text>
                  )}
                  {section.options.map((option, index) => (
                <View key={index} style={styles.optionRow}>
                  <TouchableOpacity
                    style={[
                      styles.optionItem,
                      value === option.label && styles.optionItemSelected,
                    ]}
                    onPress={() => handleSelect(option.label)}
                  >
                    <NotionTag
                      label={option.label}
                      color={option.color || getDefaultColorForLabel(
                        option.label,
                        isPrefecture,
                        isCategory,
                        stayOptionType
                      )}
                    />
                    {value === option.label && (
                      <Text style={styles.checkmark}>✓</Text>
                    )}
                  </TouchableOpacity>
                  {onOptionsChange && (
                    <View style={styles.optionActions}>
                      {(optionType || stayOptionType) && !isKanaOrder && (
                        <View style={styles.sortButtons}>
                          <TouchableOpacity
                            style={[styles.sortButton, index === 0 && styles.sortButtonDisabled]}
                            onPress={() => handleMoveUp(option)}
                            disabled={index === 0}
                          >
                            <Text style={styles.sortButtonText}>↑</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[styles.sortButton, index === section.options.length - 1 && styles.sortButtonDisabled]}
                            onPress={() => handleMoveDown(option)}
                            disabled={index === section.options.length - 1}
                          >
                            <Text style={styles.sortButtonText}>↓</Text>
                          </TouchableOpacity>
                        </View>
                      )}
                      <TouchableOpacity
                        style={styles.editButton}
                        onPress={() => {
                          console.log("Edit button pressed for index:", index);
                          handleEditOption(option);
                        }}
                      >
                        <Text style={styles.editButtonText}>編集</Text>
                      </TouchableOpacity>
                      {!isPrefecture && (
                        <TouchableOpacity
                          style={styles.deleteButton}
                          onPress={() => handleDeleteOption(option.label)}
                          disabled={busy}
                        >
                          <Text style={styles.deleteButtonText}>
                              {checkingLabel === option.label ? "確認中" : "削除"}
                            </Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  )}
                </View>
                  ))}
                </View>
              ))}
              {statusKind && optionForm}
            </ScrollView>

            {!statusKind && optionForm}

            {value && (
              <TouchableOpacity
                style={styles.clearButton}
                onPress={() => {
                  handleClear();
                  setModalVisible(false);
                }}
              >
                <Text style={styles.clearButtonText}>クリア</Text>
              </TouchableOpacity>
            )}

            <TouchableOpacity
              style={styles.closeButton}
              onPress={() => {
                setModalVisible(false);
                setEditingLabel(null);
                setFormGroup(null);
                setNewOptionText("");
                // カテゴリの場合はデフォルト色を取得、それ以外は空文字列から取得
                // Transportationの場合はデフォルトで薄いグレー
                const defaultColor = isCategory
                  ? getDefaultColorForLabel("", false, true)
                  : isTransportation
                  ? "#E5E7EB" // 薄いグレー（デフォルト）
                  : getDefaultColorForLabel("", isPrefecture, false);
                setNewOptionColor(defaultColor);
              }}
            >
              <Text style={styles.closeButtonText}>閉じる</Text>
            </TouchableOpacity>
          </View>
        </TouchableOpacity>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginBottom: 16,
  },
  label: {
    fontSize: 12,
    fontWeight: "600",
    color: "#37352f",
    marginBottom: 6,
  },
  required: {
    color: "#d93025",
  },
  selectButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: "#e9e9e7",
    borderRadius: 3,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 40,
  },
  selectedValueContainer: {
    flex: 1,
  },
  selectText: {
    fontSize: 14,
    color: "#37352f",
    flex: 1,
  },
  placeholder: {
    color: "#9b9a97",
  },
  arrow: {
    fontSize: 10,
    color: "#787774",
    marginLeft: 8,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    justifyContent: "center",
    alignItems: "center",
  },
  modalContent: {
    backgroundColor: "#ffffff",
    borderRadius: 8,
    width: "85%",
    maxWidth: 450,
    maxHeight: "75%",
    padding: 20,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: "600",
    color: "#37352f",
    marginBottom: 16,
  },
  optionsList: {
    maxHeight: 300,
  },
  kanaSortingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: 8,
  },
  kanaSortingText: {
    fontSize: 12,
    color: "#787774",
  },
  statusList: {
    flexShrink: 1,
  },
  groupSection: {
    borderBottomWidth: 1,
    borderBottomColor: "#e9e9e7",
    marginBottom: 10,
  },
  groupTitle: {
    fontSize: 12,
    fontWeight: "600",
    color: "#787774",
    marginBottom: 4,
  },
  groupEmpty: {
    fontSize: 12,
    color: "#9b9a97",
    paddingHorizontal: 12,
    paddingBottom: 10,
  },
  groupPicker: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginBottom: 8,
  },
  groupChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 3,
    borderWidth: 1,
    borderColor: "#e9e9e7",
  },
  groupChipSelected: {
    backgroundColor: "#37352f",
    borderColor: "#37352f",
  },
  groupChipText: {
    fontSize: 12,
    color: "#37352f",
  },
  groupChipTextSelected: {
    color: "#ffffff",
  },
  optionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  optionItem: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 3,
  },
  optionItemSelected: {
    backgroundColor: "#f1f1ef",
  },
  checkmark: {
    fontSize: 16,
    color: "#37352f",
    marginLeft: 8,
  },
  optionActions: {
    flexDirection: "row",
    marginLeft: 8,
  },
  editButton: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginRight: 4,
  },
  editButtonText: {
    fontSize: 12,
    color: "#3B82F6",
  },
  deleteButton: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  deleteButtonText: {
    fontSize: 12,
    color: "#d93025",
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: "600",
    color: "#787774",
    marginBottom: 8,
  },
  addOptionContainer: {
    marginTop: 16,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: "#e9e9e7",
  },
  editOptionContainer: {
    marginTop: 16,
    paddingTop: 16,
    borderTopWidth: 1,
    borderTopColor: "#e9e9e7",
  },
  addOptionInput: {
    backgroundColor: "#f7f6f3",
    borderWidth: 1,
    borderColor: "#e9e9e7",
    borderRadius: 3,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: "#37352f",
    marginBottom: 12,
  },
  addButton: {
    backgroundColor: "#37352f",
    borderRadius: 3,
    paddingVertical: 8,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  addButtonDisabled: {
    opacity: 0.5,
  },
  addButtonText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "500",
  },
  restoreButton: {
    marginTop: 8,
    paddingVertical: 8,
    borderRadius: 3,
    borderWidth: 1,
    borderColor: "#e9e9e7",
    alignItems: "center",
  },
  restoreButtonText: {
    color: "#37352f",
    fontSize: 14,
  },
  editActions: {
    flexDirection: "row",
    gap: 8,
  },
  updateButton: {
    flex: 1,
    backgroundColor: "#37352f",
    borderRadius: 3,
    paddingVertical: 8,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  updateButtonDisabled: {
    opacity: 0.5,
  },
  updateButtonText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "500",
  },
  cancelButton: {
    flex: 1,
    backgroundColor: "#f7f6f3",
    borderRadius: 3,
    paddingVertical: 8,
    paddingHorizontal: 16,
    alignItems: "center",
  },
  cancelButtonText: {
    color: "#37352f",
    fontSize: 14,
    fontWeight: "500",
  },
  clearButton: {
    marginTop: 12,
    paddingVertical: 8,
    alignItems: "center",
  },
  clearButtonText: {
    color: "#d93025",
    fontSize: 14,
  },
  closeButton: {
    marginTop: 12,
    paddingVertical: 10,
    backgroundColor: "#f7f6f3",
    borderRadius: 3,
    alignItems: "center",
  },
  closeButtonText: {
    color: "#37352f",
    fontSize: 14,
    fontWeight: "500",
  },
  infoText: {
    fontSize: 12,
    color: "#787774",
    fontStyle: "italic",
    marginTop: 8,
  },
  sortContainer: {
    marginBottom: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#e9e9e7",
  },
  sortToggle: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  checkbox: {
    flexDirection: "row",
    alignItems: "center",
  },
  checkboxText: {
    fontSize: 14,
    color: "#37352f",
  },
  saveButton: {
    backgroundColor: "#37352f",
    borderRadius: 3,
    paddingVertical: 6,
    paddingHorizontal: 12,
  },
  saveButtonText: {
    color: "#ffffff",
    fontSize: 12,
    fontWeight: "500",
  },
  sortButtons: {
    flexDirection: "row",
    marginRight: 4,
  },
  sortButton: {
    paddingHorizontal: 6,
    paddingVertical: 4,
    marginRight: 2,
    backgroundColor: "#f7f6f3",
    borderRadius: 3,
  },
  sortButtonDisabled: {
    opacity: 0.3,
  },
  sortButtonText: {
    fontSize: 12,
    color: "#37352f",
  },
});

