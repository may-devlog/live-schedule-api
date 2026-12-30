// Notion風のマルチセレクトコンポーネント
import React, { useState, useEffect, useRef } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  Modal,
  StyleSheet,
  TextInput,
  Alert,
  ActivityIndicator,
} from "react-native";
import type { SelectOption } from "../types/select-option";
import { appendOption, getDefaultColorForLabel, sortByOrder } from "../types/select-option";
import { NotionTag } from "./notion-tag";
import { ColorPicker } from "./color-picker";
import { ParentPicker } from "./parent-picker";
import { ReorderList, ReorderScrollView, TREE_INDENT, type TreeReorder } from "./reorderable-list";
import { saveSelectOptions, loadSelectOptionsSortOrder, saveSelectOptionsSortOrder } from "../utils/select-options-storage";
import { sortByKanaOrder } from "../utils/kana-reading";
import { confirmDeleteOption } from "../utils/confirm-delete-option";
import {
  applyDrop,
  arrangeByParent,
  canBeParent,
  depthOf,
  editPerformer,
  isUsableParent,
  normalizeParents,
  planDrop,
  setGroup,
  stepOption,
  subtreeOf,
} from "../utils/option-parent";
import { renameOption } from "../utils/rename-option";
import { notifySaveError } from "../utils/option-save-error";

type NotionMultiSelectProps = {
  label: string;
  value: string | null; // カンマ区切りの文字列
  options: SelectOption[];
  onValueChange: (value: string | null) => void;
  // 保存できたかを返す。savedがtrueのときはサーバーに保存済みなので、画面の一覧にだけ反映する
  onOptionsChange: (options: SelectOption[], saved?: boolean) => Promise<boolean>;
  placeholder?: string;
  required?: boolean;
  sharedOptionsKey?: string; // 選択肢を共有するキー（例: "TARGETS"）
  optionType?: "TARGETS"; // 選択肢タイプ（並び替え機能用）
  onOptionRenamed?: (from: string, to: string) => void; // 同じ選択肢を使う他の項目の値を合わせるため
};

function splitValues(value: string | null): string[] {
  return (value ?? "").split(",").map((v) => v.trim()).filter((v) => v);
}

function joinValues(values: string[]): string | null {
  return values.join(", ") || null;
}

const optionKey = (option: SelectOption) => option.label;

export function NotionMultiSelect({
  label,
  value,
  options,
  onValueChange,
  onOptionsChange,
  placeholder = "選択してください",
  required = false,
  sharedOptionsKey,
  optionType,
  onOptionRenamed,
}: NotionMultiSelectProps) {
  const [showModal, setShowModal] = useState(false);
  const [tempOptions, setTempOptions] = useState<SelectOption[]>(options);
  const [newOptionText, setNewOptionText] = useState("");
  const [newOptionColor, setNewOptionColor] = useState(getDefaultColorForLabel(""));
  const [newOptionParent, setNewOptionParent] = useState<string | null>(null); // 追加・編集中の選択肢の親
  const [newGroupName, setNewGroupName] = useState(""); // 編集中の選択肢のグループ名。空なら選択肢の名前のまま
  const [showColorPicker, setShowColorPicker] = useState(false);
  const [editingLabel, setEditingLabel] = useState<string | null>(null); // 編集中の選択肢
  const [isKanaOrder, setIsKanaOrder] = useState(false); // 五十音順かどうか
  const [displayedOptions, setDisplayedOptions] = useState<SelectOption[]>(options);
  const [isSaving, setIsSaving] = useState(false);
  const [isLoadingSortOrder, setIsLoadingSortOrder] = useState(true);
  const [isSortingKana, setIsSortingKana] = useState(false);

  // 選択された値を配列に変換（選択順を保持）
  const selectedValues = splitValues(value);

  const [isRenaming, setIsRenaming] = useState(false); // 名前の変更を保存中か
  const [checkingLabel, setCheckingLabel] = useState<string | null>(null); // 使用状況を確認中の選択肢
  // 使用状況の確認（通信）を待つ間に変わった内容を、削除時に反映するための最新値
  const latest = useRef({ value, showModal });
  useEffect(() => {
    latest.current = { value, showModal };
  }, [value, showModal]);
  // 一覧を開くたびに変わる番号。通信中に開き直された一覧に、前の操作の続きを出さないために使う
  const openCount = useRef(0);
  const valueAtOpen = useRef<string | null>(null); // 一覧を開いたときの選択。「キャンセル」で戻すために使う
  // 選択中に削除した名前。枠の外を押して閉じ、削除を取り消すときに選択へ戻す
  const deletedWhileSelected = useRef(new Set<string>());
  useEffect(() => {
    if (showModal) openCount.current += 1;
  }, [showModal]);
  // 通信の結果を待つ間は、同じ一覧を書き換える操作を受け付けない
  const busy = isRenaming || isSaving || checkingLabel !== null;

  // 削除を含む一覧を保存できたとき、削除した名前を選択から外す
  // 「キャンセル」で戻す選択と、保存中に「キャンセル」を押して戻った選択の両方が対象
  const dropSavedDeletions = (updated: SelectOption[]) => {
    const isDeleted = (label: string) =>
      options.some((opt) => opt.label === label) && !updated.some((opt) => opt.label === label);
    valueAtOpen.current = joinValues(splitValues(valueAtOpen.current).filter((v) => !isDeleted(v)));
    const current = splitValues(latest.current.value);
    if (current.some(isDeleted)) onValueChange(joinValues(current.filter((v) => !isDeleted(v))));
  };

  // 選択されたオプションを取得（選択順を保持）
  const selectedOptions = selectedValues
    .map((label) => tempOptions.find((opt) => opt.label === label))
    .filter((opt): opt is SelectOption => opt !== undefined);

  // 名前の変更だけを保存したとき、まだ決定していない他の編集を残した一覧
  const unsavedOptions = useRef<SelectOption[] | null>(null);
  useEffect(() => {
    const next = unsavedOptions.current ?? options;
    unsavedOptions.current = null;
    setTempOptions(next);
    setDisplayedOptions(next);
  }, [options]);

  // 並び順の設定を読み込む（optionTypeまたはoptionsが変更されたときに再読み込み）
  useEffect(() => {
    if (optionType) {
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
  }, [optionType, options]);

  // 五十音順/カスタム順の切り替え
  useEffect(() => {
    let cancelled = false;
    if (isKanaOrder) {
      setIsSortingKana(true);
      sortByKanaOrder(tempOptions).then((sorted) => {
        if (!cancelled) {
          setDisplayedOptions(arrangeByParent(sorted));
          setIsSortingKana(false);
        }
      });
    } else {
      // 通信中に五十音順→カスタム順へ切り替えられた場合、進行中のPromiseは
      // cancelledとなりその.then()内のsetIsSortingKana(false)は実行されない
      // ため、ここで確実に解除しておく（スピナーが残り続けるのを防ぐ）
      setIsSortingKana(false);
      setDisplayedOptions(arrangeByParent(sortByOrder(tempOptions)));
    }
    return () => {
      cancelled = true;
    };
  }, [isKanaOrder, tempOptions]);

  const handleToggleOption = (option: SelectOption) => {
    const isSelected = selectedValues.includes(option.label);
    let newSelectedValues: string[];

    if (isSelected) {
      newSelectedValues = selectedValues.filter((v) => v !== option.label);
    } else {
      newSelectedValues = [...selectedValues, option.label];
    }

    onValueChange(
      newSelectedValues.length > 0 ? newSelectedValues.join(", ") : null
    );
  };

  // 追加・編集の入力欄を空に戻す
  const resetForm = () => {
    setEditingLabel(null);
    setNewOptionText("");
    setNewOptionColor(getDefaultColorForLabel(""));
    setNewOptionParent(null);
    setNewGroupName("");
  };

  // 選んだ親が使えなくなっていたら、今の親に戻して知らせる
  const rejectParent = () => {
    setNewOptionParent(editingLabel === null ? null : parentOf(editingLabel));
    notifySaveError(null, "選んだ親は、並び替えや削除によって選べなくなりました。親を確認してから、もう一度お試しください。");
  };

  const handleAddOption = () => {
    if (!newOptionText.trim() || busy) return;

    const trimmed = newOptionText.trim();
    // 既に存在する場合は追加しない（重複防止）
    if (tempOptions.some((opt) => opt.label === trimmed)) {
      Alert.alert("エラー", "同じ名前の選択肢が既に存在します");
      return;
    }

    if (!isUsableParent(tempOptions, null, newOptionParent)) return rejectParent();

    const newOption: SelectOption = {
      label: trimmed,
      color: newOptionColor,
    };

    // 最後に追加する。親を選んだ場合は、そのグループの最後になる
    const updatedOptions = setGroup(appendOption(tempOptions, newOption), trimmed, { parent: newOptionParent });
    setTempOptions(updatedOptions);
    // モーダルを閉じないように、onOptionsChangeは呼ばない（モーダルを閉じる時に呼ぶ）
    resetForm();

    // 新しいオプションを自動的に選択
    const newSelectedValues = [...selectedValues, trimmed];
    onValueChange(newSelectedValues.join(", "));
  };

  const handleEditOption = (option: SelectOption) => {
    if (busy) return;
    setEditingLabel(option.label);
    setNewOptionText(option.label);
    setNewOptionColor(option.color || getDefaultColorForLabel(option.label));
    setNewOptionParent(option.parent ?? null);
    setNewGroupName(option.groupName ?? "");
    setShowColorPicker(false);
  };

  const handleUpdateOption = async () => {
    const newLabel = newOptionText.trim();
    if (editingLabel === null || !newLabel || busy) return;
    const oldLabel = editingLabel;
    if (!tempOptions.some((opt) => opt.label === oldLabel)) {
      setEditingLabel(null); // 編集中に一覧から無くなった
      return;
    }
    // 既にある名前にまとめる場合、選んだ親は使われない
    const isMerge = newLabel !== oldLabel && tempOptions.some((opt) => opt.label === newLabel);
    if (!isMerge && !isUsableParent(tempOptions, oldLabel, newOptionParent)) return rejectParent();
    const newGroup = { parent: newOptionParent, groupName: newGroupName };
    const updatedOptions = editPerformer(tempOptions, oldLabel, newLabel, newOptionColor, newGroup);

    // 選択されていた場合は選択も更新（まとめた結果の重複は除く）
    const renameIn = (current: string | null) =>
      joinValues([...new Set(splitValues(current).map((v) => (v === oldLabel ? newLabel : v)))]);
    const renameSelected = () => {
      if (splitValues(latest.current.value).includes(oldLabel)) {
        onValueChange(renameIn(latest.current.value));
      }
    };

    if (newLabel === oldLabel || !options.some((opt) => opt.label === oldLabel)) {
      // 名前以外の変更か、まだ保存していない選択肢の変更
      // モーダルを閉じないように、onOptionsChangeは呼ばない（モーダルを閉じる時に呼ぶ）
      setTempOptions(updatedOptions);
      renameSelected();
    } else {
      // 名前が変わる場合は、登録済みのデータも合わせてその場で変更する
      // まだ決定していない他の追加や削除は一緒に保存しないよう、保存済みの一覧を元にする
      const opened = openCount.current;
      // 選んだ親が、まだ決定していない移動などを前提にしている場合は、保存済みの親のままにする
      // 選んだ親は他の編集と一緒に画面に残り、「決定」で保存される
      // グループ名も、まだ決定していない移動で子がいなくなって消えた場合は、保存済みのままにする
      const saved = options.find((opt) => opt.label === oldLabel);
      const savedOptions = editPerformer(options, oldLabel, newLabel, newOptionColor, {
        parent: isUsableParent(options, oldLabel, newOptionParent) ? newOptionParent : saved?.parent ?? null,
        groupName: hasChildren(oldLabel) ? newGroupName : saved?.groupName,
      });
      setIsRenaming(true);
      const renamed = await renameOption({
        column: "TARGETS",
        from: oldLabel,
        to: newLabel,
        options: savedOptions,
        previous: options,
        isMerge: options.some((opt) => opt.label === newLabel),
      });
      setIsRenaming(false);
      if (!renamed) return;

      // データは変更済みのため、「キャンセル」で一覧だけ元に戻らないよう親にも反映する
      const isOpen = latest.current.showModal && openCount.current === opened;
      if (isOpen && tempOptions !== options) unsavedOptions.current = updatedOptions;
      await onOptionsChange(savedOptions, true);
      onOptionRenamed?.(oldLabel, newLabel);
      valueAtOpen.current = renameIn(valueAtOpen.current);
      renameSelected();
    }

    resetForm();
  };

  const handleRemoveOption = async (label: string) => {
    if (busy) return;
    const opened = openCount.current;
    setCheckingLabel(label);
    const confirmed = await confirmDeleteOption({
      column: "TARGETS",
      label,
      isSelected: selectedValues.includes(label),
      isOpen: () => latest.current.showModal && openCount.current === opened,
      note: hasChildren(label) ? "このグループに入っている選択肢は、グループから外れます。" : undefined,
    });
    setCheckingLabel(null);
    if (!confirmed) return;

    setTempOptions((prev) => normalizeParents(prev.filter((opt) => opt.label !== label)));
    if (editingLabel === label) resetForm();
    else if (newOptionParent === label) setNewOptionParent(null);
    // モーダルを閉じないように、onOptionsChangeは呼ばない（モーダルを閉じる時に呼ぶ）

    // 選択されていた場合は選択からも削除
    const currentValues = splitValues(latest.current.value);
    if (currentValues.includes(label)) {
      deletedWhileSelected.current.add(label);
      onValueChange(joinValues(currentValues.filter((v) => v !== label)));
    } else {
      deletedWhileSelected.current.delete(label);
    }
  };

  const handleClear = () => {
    onValueChange(null);
  };

  const handleOpen = () => {
    valueAtOpen.current = value;
    deletedWhileSelected.current.clear();
    setShowModal(true);
  };

  // 選択も含めて、一覧を開いたときの状態に戻す（保存済みの名前の変更は残る）
  const handleCancel = () => {
    setTempOptions(options);
    if (valueAtOpen.current !== value) onValueChange(valueAtOpen.current);
    setShowModal(false);
  };

  // 枠の外を押すなどして閉じたとき。選び直した内容は残し、保存していない選択肢の追加・削除だけを取り消す
  const handleDismiss = () => {
    const has = (list: SelectOption[], label: string) => list.some((opt) => opt.label === label);
    const kept = selectedValues.filter((v) => has(options, v) || !has(tempOptions, v));
    const restored = [...deletedWhileSelected.current].filter(
      (v) => has(options, v) && !has(tempOptions, v) && !kept.includes(v)
    );
    const next = joinValues([...kept, ...restored]);
    if (next !== joinValues(selectedValues)) onValueChange(next);
    setTempOptions(options);
    setShowModal(false);
  };

  const handleConfirm = async () => {
    if (busy) return;
    const opened = openCount.current;
    // 一覧を変更した場合は親コンポーネントが保存する。できなければ、開いたままにして変更を残す
    // （エラーの表示は親コンポーネントで行われる）
    if (tempOptions !== options) {
      setIsSaving(true);
      try {
        if (!(await onOptionsChange(tempOptions))) return;
        dropSavedDeletions(tempOptions);
      } finally {
        setIsSaving(false);
      }
      if (openCount.current !== opened) return; // 保存中に閉じて、開き直された
    }
    setShowModal(false);
  };

  // 五十音順の切り替えハンドラー
  const handleToggleKanaOrder = async () => {
    const newKanaOrder = !isKanaOrder;
    setIsKanaOrder(newKanaOrder);
    if (optionType) {
      try {
        await saveSelectOptionsSortOrder(optionType, newKanaOrder ? 'kana' : 'custom');
      } catch (error) {
        console.error("Failed to save sort order:", error);
      }
    }
  };

  // ドラッグで並び替えたときのハンドラー
  const applyMove = (updatedOptions: SelectOption[] | null) => {
    if (!updatedOptions || busy) return;
    setTempOptions(updatedOptions);
    setDisplayedOptions(updatedOptions); // 離した直後に元の並びが見えないよう、同時に反映する
    // 編集中の選択肢を動かしたときや、選んだ親が使えなくなったときは、入力欄の親を今の親に合わせる
    const moved = updatedOptions.find((opt) => opt.label === editingLabel)?.parent ?? null;
    const isMoved = editingLabel !== null && moved !== parentOf(editingLabel);
    if (isMoved || !isUsableParent(updatedOptions, editingLabel, newOptionParent)) setNewOptionParent(moved);
    // モーダルを閉じないように、onOptionsChangeは呼ばない（モーダルを閉じる時に呼ぶ）
  };

  const hasChildren = (label: string) => tempOptions.some((opt) => opt.parent === label);
  const parentOf = (label: string) => tempOptions.find((opt) => opt.label === label)?.parent ?? null;
  const tree: TreeReorder = {
    blockSize: (label) => subtreeOf(displayedOptions, label).length,
    plan: (label, target) => {
      const plan = planDrop(displayedOptions, label, target.key, target.position);
      if (!plan) return null;
      const changed = plan.parent !== parentOf(label);
      return {
        index: plan.index,
        depth: plan.parent === null ? 0 : depthOf(displayedOptions, plan.parent) + 1,
        hint: !changed ? undefined : plan.parent ? `${plan.parent}とグループ化する` : "グループから外す",
      };
    },
    onDrop: (label, target) => {
      const plan = planDrop(displayedOptions, label, target.key, target.position);
      if (plan) applyMove(applyDrop(displayedOptions, label, plan));
    },
    onStep: (label, direction) => applyMove(stepOption(displayedOptions, label, direction)),
  };
  const parentCandidates = displayedOptions.filter((opt) => canBeParent(displayedOptions, editingLabel, opt.label));
  const parentPicker = (
    <ParentPicker
      key={editingLabel ?? ""}
      value={newOptionParent}
      candidates={parentCandidates}
      depthOf={(label) => depthOf(displayedOptions, label)}
      onValueChange={setNewOptionParent}
      disabledReason={
        editingLabel !== null && parentCandidates.length === 0 && hasChildren(editingLabel)
          ? "孫までいるため、選べません"
          : undefined
      }
    />
  );

  // 保存ボタンのハンドラー
  const handleSaveOrder = async () => {
    if (!optionType || !onOptionsChange || busy) return;
    try {
      setIsSaving(true);
      // displayedOptionsの順序に基づいてoptionsを更新
      const updatedOptions = displayedOptions.map((opt, index) => {
        const originalOpt = tempOptions.find((o) => o.label === opt.label);
        return {
          ...originalOpt || opt,
          order: index,
        };
      });
      await saveSelectOptions(optionType, updatedOptions, options, isKanaOrder ? 'kana' : 'custom');
      Alert.alert("保存完了", "並び順を保存しました");
      setTempOptions(updatedOptions);
      await onOptionsChange(updatedOptions, true); // 保存済みの内容を親の一覧にも反映する
      dropSavedDeletions(updatedOptions);
    } catch (error) {
      console.error("Failed to save order:", error);
      notifySaveError(error, "並び順の保存に失敗しました");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.label}>
        {label}
        {required && <Text style={styles.required}> *</Text>}
      </Text>
      <TouchableOpacity
        style={styles.selectButton}
        onPress={handleOpen}
      >
        <View style={styles.selectedContainer}>
          {selectedOptions.length === 0 ? (
            <Text style={[styles.selectText, styles.placeholder]}>
              {placeholder}
            </Text>
          ) : (
            <View style={styles.tagsContainer}>
              {selectedOptions.map((opt) => (
                <NotionTag
                  key={opt.label}
                  label={opt.label}
                  color={opt.color}
                />
              ))}
            </View>
          )}
        </View>
        {value && (
          <TouchableOpacity
            onPress={(e) => {
              e.stopPropagation();
              handleClear();
            }}
            style={styles.clearIcon}
          >
            <Text style={styles.clearIconText}>×</Text>
          </TouchableOpacity>
        )}
      </TouchableOpacity>

      <Modal
        visible={showModal}
        transparent={true}
        animationType="fade"
        onRequestClose={handleDismiss}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={handleDismiss}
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
            
            {/* 並び替え設定（optionTypeが指定されている場合のみ表示） */}
            {optionType && onOptionsChange && (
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

            {editingLabel !== null ? (
              <View>
                <Text style={styles.sectionTitle}>選択肢を編集</Text>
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
                {parentPicker}
                {hasChildren(editingLabel) && (
                  <View style={styles.groupNameRow}>
                    <Text style={styles.groupNameLabel}>グループ名</Text>
                    <TextInput
                      style={styles.groupNameInput}
                      value={newGroupName}
                      onChangeText={setNewGroupName}
                      placeholder={newOptionText.trim() || editingLabel}
                      placeholderTextColor="#9b9a97"
                      accessibilityLabel="グループ名"
                    />
                  </View>
                )}
                <View style={styles.editActions}>
                  <TouchableOpacity
                    style={[
                      styles.updateButton,
                      (!newOptionText.trim() || isRenaming) && styles.updateButtonDisabled,
                    ]}
                    onPress={(e) => {
                      // 更新ボタンのクリックでモーダルが閉じないようにする
                      if (e && e.nativeEvent) {
                        e.stopPropagation();
                      }
                      handleUpdateOption();
                    }}
                    disabled={!newOptionText.trim() || isRenaming}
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
                      resetForm();
                    }}
                  >
                    <Text style={styles.cancelButtonText}>キャンセル</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              onOptionsChange && (
                <View>
                  <Text style={styles.sectionTitle}>新しい選択肢を追加</Text>
                  <TextInput
                    style={styles.addOptionInput}
                    value={newOptionText}
                    onChangeText={setNewOptionText}
                    placeholder="選択肢名"
                    placeholderTextColor="#9b9a97"
                  />
                  <ColorPicker
                    value={newOptionColor}
                    onValueChange={setNewOptionColor}
                    label="色"
                    inline={true}
                  />
                  {parentPicker}
                  <TouchableOpacity
                    style={[
                      styles.addButton,
                      (!newOptionText.trim() || busy) && styles.addButtonDisabled,
                    ]}
                    onPress={handleAddOption}
                    disabled={!newOptionText.trim() || busy}
                  >
                    <Text style={styles.addButtonText}>追加</Text>
                  </TouchableOpacity>
                </View>
              )
            )}

            {/* オプション一覧 */}
            {isSortingKana && (
              <View style={styles.kanaSortingRow}>
                <ActivityIndicator size="small" color="#37352f" />
                <Text style={styles.kanaSortingText}>並び替え中...</Text>
              </View>
            )}
            <ReorderScrollView style={styles.optionsList}>
              <ReorderList
                items={displayedOptions}
                keyOf={optionKey}
                disabled={busy}
                tree={tree}
                renderItem={(option, handle) => {
                const isSelected = selectedValues.includes(option.label);
                return (
                  <View style={[styles.optionRow, !!option.parent && { marginLeft: TREE_INDENT * depthOf(displayedOptions, option.label) }]}>
                    <TouchableOpacity
                      style={[
                        styles.optionItem,
                        isSelected && styles.optionItemSelected,
                      ]}
                      onPress={() => handleToggleOption(option)}
                    >
                      <View style={styles.optionNames}>
                        <NotionTag
                          label={option.label}
                          color={option.color}
                        />
                        {!!option.groupName && (
                          <Text style={styles.groupNameNote} numberOfLines={1}>{option.groupName}</Text>
                        )}
                      </View>
                      {isSelected && (
                        <Text style={styles.checkmark}>✓</Text>
                      )}
                    </TouchableOpacity>
                    {onOptionsChange && (
                      <View style={styles.optionActions}>
                        {optionType && !isKanaOrder && handle}
                        <TouchableOpacity
                          style={styles.editButton}
                          onPress={() => {
                            handleEditOption(option);
                          }}
                        >
                          <Text style={styles.editButtonText}>編集</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.deleteButton}
                          onPress={() => handleRemoveOption(option.label)}
                          disabled={busy}
                        >
                          <Text style={styles.deleteButtonText}>
                              {checkingLabel === option.label ? "確認中" : "削除"}
                            </Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                );
                }}
              />
            </ReorderScrollView>

            <View style={styles.buttonRow}>
              <TouchableOpacity
                style={styles.cancelButton}
                onPress={handleCancel}
              >
                <Text style={styles.cancelButtonText}>キャンセル</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.confirmButton, busy && styles.updateButtonDisabled]}
                onPress={handleConfirm}
                disabled={busy}
              >
                <Text style={styles.confirmButtonText}>決定</Text>
              </TouchableOpacity>
            </View>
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
    width: "100%",
    maxWidth: "100%",
  },
  selectedContainer: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    minWidth: 0, // flexアイテムが親要素の幅を超えないようにする
  },
  selectText: {
    fontSize: 14,
    color: "#37352f",
  },
  placeholder: {
    color: "#9b9a97",
  },
  tagsContainer: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    minWidth: 0, // flexアイテムが親要素の幅を超えないようにする
  },
  tag: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 3,
    marginRight: 4,
  },
  tagText: {
    fontSize: 12,
    color: "#37352f",
    fontWeight: "500",
  },
  clearIcon: {
    marginLeft: 8,
    padding: 4,
  },
  clearIconText: {
    fontSize: 18,
    color: "#787774",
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
    width: "90%",
    maxWidth: 500,
    maxHeight: "80%",
    padding: 20,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: "600",
    color: "#37352f",
    marginBottom: 16,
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
  optionsList: {
    maxHeight: 300,
    marginBottom: 16,
  },
  optionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
  },
  groupNameRow: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 12 },
  groupNameLabel: { fontSize: 12, fontWeight: "600", color: "#37352f" },
  groupNameInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: "#e9e9e7",
    borderRadius: 3,
    fontSize: 14,
    color: "#37352f",
  },
  // 名前とグループ名が1行に収まらなければ、グループ名を次の行に置く
  optionNames: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", flexShrink: 1, columnGap: 8, rowGap: 2 },
  groupNameNote: { maxWidth: "100%", fontSize: 11, color: "#787774" },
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
    alignItems: "center",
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
  buttonRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 20,
  },
  cancelButton: {
    flex: 1,
    paddingVertical: 12,
    alignItems: "center",
    marginRight: 8,
    borderRadius: 3,
    backgroundColor: "#f7f6f3",
  },
  cancelButtonText: {
    color: "#37352f",
    fontSize: 14,
    fontWeight: "500",
  },
  confirmButton: {
    flex: 1,
    paddingVertical: 12,
    alignItems: "center",
    marginLeft: 8,
    borderRadius: 3,
    backgroundColor: "#37352f",
  },
  confirmButtonText: {
    color: "#ffffff",
    fontSize: 14,
    fontWeight: "500",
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
});

