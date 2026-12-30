// 出演者の選択肢の親（グループ）を選ぶ欄。選択肢の一覧の中に開いて使う
import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import type { SelectOption } from "../types/select-option";
import { NotionTag } from "./notion-tag";

const SEARCH_THRESHOLD = 8; // 候補がこれより多ければ、絞り込み欄を出す

type ParentPickerProps = {
  value: string | null;
  candidates: SelectOption[]; // 親にできる選択肢
  depthOf: (label: string) => number; // 字下げの段数
  onValueChange: (parent: string | null) => void;
  disabledReason?: string; // 選べない場合の理由
};

export function ParentPicker({ value, candidates, depthOf, onValueChange, disabledReason }: ParentPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const selected = candidates.find((opt) => opt.label === value);
  const keyword = query.trim().toLowerCase();
  const matched = candidates.filter((opt) => opt.label.toLowerCase().includes(keyword));

  const select = (parent: string | null) => {
    onValueChange(parent);
    setOpen(false);
    setQuery("");
  };

  return (
    <View style={styles.container}>
      <View style={styles.row}>
        <Text style={styles.label}>親の選択肢</Text>
        {disabledReason ? (
          <Text style={styles.reason}>{disabledReason}</Text>
        ) : (
          <TouchableOpacity
            style={styles.button}
            onPress={() => setOpen(!open)}
            accessibilityRole="button"
            accessibilityLabel={`親の選択肢：${selected?.label ?? "なし"}`}
            accessibilityState={{ expanded: open }}
          >
            <View style={styles.value}>
              {selected ? <NotionTag label={selected.label} color={selected.color} /> : <Text style={styles.none}>なし</Text>}
            </View>
            <Text style={styles.arrow}>{open ? "▲" : "▼"}</Text>
          </TouchableOpacity>
        )}
      </View>
      {open && !disabledReason && (
        <View style={styles.menu}>
          {candidates.length > SEARCH_THRESHOLD && (
            <TextInput
              style={styles.search}
              value={query}
              onChangeText={setQuery}
              placeholder="名前で絞り込み"
              placeholderTextColor="#9b9a97"
            />
          )}
          <ScrollView style={styles.list} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
            {!keyword && (
              <TouchableOpacity style={styles.item} onPress={() => select(null)}>
                <Text style={styles.none}>なし</Text>
              </TouchableOpacity>
            )}
            {matched.map((opt) => (
              <TouchableOpacity key={opt.label} style={[styles.item, { paddingLeft: 12 + depthOf(opt.label) * 20 }]} onPress={() => select(opt.label)}>
                <NotionTag label={opt.label} color={opt.color} />
              </TouchableOpacity>
            ))}
            {!!keyword && matched.length === 0 && <Text style={styles.reason}>見つかりません</Text>}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginBottom: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  label: { fontSize: 12, fontWeight: "600", color: "#37352f" },
  reason: { flex: 1, fontSize: 12, color: "#787774", paddingVertical: 6 },
  button: {
    flex: 1,
    minWidth: 0,
    minHeight: 36,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: "#e9e9e7",
    borderRadius: 3,
    backgroundColor: "#ffffff",
  },
  value: { flex: 1, minWidth: 0 },
  none: { fontSize: 13, color: "#787774" },
  arrow: { fontSize: 10, color: "#787774", marginLeft: 8 },
  menu: { marginTop: 4, borderWidth: 1, borderColor: "#e9e9e7", borderRadius: 3, backgroundColor: "#ffffff" },
  search: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
    color: "#37352f",
    borderBottomWidth: 1,
    borderBottomColor: "#e9e9e7",
  },
  list: { maxHeight: 150 },
  item: { paddingHorizontal: 12, paddingVertical: 7 },
});
