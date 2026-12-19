// app/new.tsx
import React, { useState, useEffect } from "react";
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  Alert,
  ScrollView,
  Platform,
} from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { authenticatedFetch, getApiUrl } from "../utils/api";
import { NotionSelect } from "../components/notion-select";
import { NotionMultiSelect } from "../components/notion-multi-select";
import { NotionDatePicker } from "../components/notion-date-picker";
import { NotionRelation } from "../components/notion-relation";
import type { SelectOption } from "../types/select-option";
import type { Schedule } from "./HomeScreen";
import {
  getDefaultOptions,
  loadSelectOptions,
  saveSelectOptions,
} from "../utils/select-options-storage";
import { notifySaveError } from "../utils/option-save-error";
import { getInitialStatus, getStatusToSave } from "../utils/status-group";
import { useAuth } from "@/contexts/AuthContext";
import { AppHeader, PublicFooter } from "../components/GenBGTBrand";
import { useTheme, type ThemeColors } from "../contexts/ThemeContext";
import { ScheduleImportCard } from "../components/ScheduleImportCard";

export default function NewScheduleScreen() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const router = useRouter();
  const { copyFrom, date: initialDate } = useLocalSearchParams<{ copyFrom?: string; date?: string }>();
  const { isAuthenticated, isLoading: isAuthLoading } = useAuth();

  // 未ログインの場合はログイン画面にリダイレクト
  // 認証状態の読み込みが完了する前にリダイレクトすると、保存済みトークンが
  // あるユーザーまで一瞬ログイン画面に飛ばされてしまうため、isLoading完了を待つ
  React.useEffect(() => {
    if (!isAuthLoading && !isAuthenticated) {
      router.replace("/login");
    }
  }, [isAuthLoading, isAuthenticated, router]);

  // 選択肢の状態管理（SelectOption型）
  const [categories, setCategories] = useState<SelectOption[]>([]);
  const [areas, setAreas] = useState<SelectOption[]>([]);
  const [targets, setTargets] = useState<SelectOption[]>([]);
  const [lineupOptions, setLineupOptions] = useState<SelectOption[]>([]);
  const [sellers, setSellers] = useState<SelectOption[]>([]);
  const [statuses, setStatuses] = useState<SelectOption[]>([]);
  const [groups, setGroups] = useState<SelectOption[]>([]);
  const [optionsLoaded, setOptionsLoaded] = useState(false); // 選択肢の読み込みが終わったか

  // 選択肢を読み込む
  useEffect(() => {
    const loadOptions = async () => {
      // データベースから直接選択肢を読み込む（認証されていない場合でも試行）
      const loadFromDatabase = async (optionType: "CATEGORIES" | "AREAS" | "TARGETS" | "SELLERS" | "STATUSES" | "GROUPS"): Promise<SelectOption[]> => {
        try {
          const res = await authenticatedFetch(getApiUrl(`/select-options/${optionType.toLowerCase()}`));
          if (res.ok) {
            const data = await res.json();
            // 新しい形式（{ options, sort_order }）と古い形式（配列）の両方に対応
            const options: SelectOption[] = Array.isArray(data) ? data : (data.options || []);
            if (options.length > 0) {
              return options;
            }
          }
        } catch (error) {
          console.log(`[New] Failed to load ${optionType} from database, trying local storage:`, error);
        }
        // データベースから読み込めない場合は、ローカルストレージから読み込む
        return await loadSelectOptions(optionType);
      };

      const [cats, areasData, targetsData, sellersData, statusesData, groupsData] =
        await Promise.all([
          loadFromDatabase("CATEGORIES"),
          loadFromDatabase("AREAS"),
          loadFromDatabase("TARGETS"),
          loadFromDatabase("SELLERS"),
          loadFromDatabase("STATUSES"),
          loadFromDatabase("GROUPS"),
        ]);
      setCategories(cats);
      setAreas(areasData);
      // Lineupの選択肢をTargetで使用（Lineup側から編集）
      setLineupOptions(targetsData);
      setTargets(targetsData); // TargetはLineupの選択肢を読み込む（編集不可）
      setSellers(sellersData);
      setStatuses(statusesData);
      setStatus((current) => current ?? getInitialStatus(statusesData, "live"));
      setGroups(groupsData);
      setOptionsLoaded(true);
    };
    loadOptions();
  }, []);

  // 既存データを複製する場合の読み込み
  // 注意: traffic_ids, stay_ids, related_schedule_ids は複製しない
  useEffect(() => {
    if (!copyFrom) return;

    const loadScheduleForCopy = async () => {
      try {
        const res = await authenticatedFetch(getApiUrl("/schedules"));
        if (!res.ok) throw new Error(`status: ${res.status}`);
        const data: Schedule[] = await res.json();
        // copyFromはユーザーごとの連番(user_seq)（/new?copyFrom=... はuser_seqベースのURLから生成される）
        const found = data.find((s) => s.user_seq != null && s.user_seq.toString() === copyFrom);
        if (!found) {
          console.warn("Schedule not found for copy:", copyFrom);
          return;
        }

        // フォームに既存データを設定
        // traffic_ids, stay_ids, related_schedule_ids は複製しない
        setTitle(found.title || "");
        setGroup(found.group || "");
        setArea(found.area || null);
        setVenue(found.venue || "");
        setDate(found.date || null);
        setOpenTime(found.open || null);
        setStartTime(found.start || null);
        setEndTime(found.end || null);
        setNotes(found.notes || "");
        setCategory(found.category || null);
        setTarget(found.target || null);
        setLineup(found.lineup || "");
        setSeller(found.seller || null);
        setTicketFee(found.ticket_fee?.toString() || "");
        setDrinkFee(found.drink_fee?.toString() || "");
        setOther(found.other?.toString() || "");
        setStatus(found.status || "Pending");
        // 注意: traffic_ids, stay_ids, related_schedule_ids は意図的に複製しない
      } catch (e: any) {
        console.error("Error loading schedule for copy:", e);
      }
    };

    loadScheduleForCopy();
  }, [copyFrom]);

  // URLパラメータから日付を設定（copyFromがない場合のみ）
  useEffect(() => {
    if (!copyFrom && initialDate) {
      setDate(initialDate);
    }
  }, [initialDate, copyFrom]);

  // 選択肢の変更を保存
  const handleCategoriesChange = async (newCategories: SelectOption[], saved = false) => {
    try {
      if (!saved) await saveSelectOptions("CATEGORIES", newCategories, categories);
      setCategories(newCategories);
      return true;
    } catch (error) {
      console.error("Failed to save categories:", error);
      notifySaveError(error);
      return false;
    }
  };

  const handleAreasChange = async (newAreas: SelectOption[], saved = false) => {
    try {
      if (!saved) await saveSelectOptions("AREAS", newAreas, areas);
      setAreas(newAreas);
      return true;
    } catch (error) {
      console.error("Failed to save areas:", error);
      notifySaveError(error);
      return false;
    }
  };

  const handleLineupOptionsChange = async (newLineupOptions: SelectOption[], saved = false) => {
    // Lineupの選択肢をTARGETSとして保存
    try {
      if (!saved) await saveSelectOptions("TARGETS", newLineupOptions, lineupOptions);
      setLineupOptions(newLineupOptions);
      setTargets(newLineupOptions); // Targetも同じ選択肢を使用
      return true;
    } catch (error) {
      console.error("Failed to save lineup options:", error);
      notifySaveError(error);
      return false;
    }
  };

  const handleSellersChange = async (newSellers: SelectOption[], saved = false) => {
    try {
      if (!saved) await saveSelectOptions("SELLERS", newSellers, sellers);
      setSellers(newSellers);
      return true;
    } catch (error) {
      console.error("Failed to save sellers:", error);
      notifySaveError(error);
      return false;
    }
  };

  const handleStatusesChange = async (newStatuses: SelectOption[], saved = false) => {
    try {
      if (!saved) await saveSelectOptions("STATUSES", newStatuses, statuses);
      setStatuses(newStatuses);
      return true;
    } catch (error) {
      console.error("Failed to save statuses:", error);
      notifySaveError(error);
      return false;
    }
  };

  const handleGroupsChange = async (newGroups: SelectOption[], saved = false) => {
    try {
      if (!saved) await saveSelectOptions("GROUPS", newGroups, groups);
      setGroups(newGroups);
      return true;
    } catch (error) {
      console.error("Failed to save groups:", error);
      notifySaveError(error);
      return false;
    }
  };

  // 必須
  const [title, setTitle] = useState("");
  // 任意（未入力時はtitleを使用）
  const [group, setGroup] = useState<string | null>(null);
  const [area, setArea] = useState<string | null>(null);
  const [venue, setVenue] = useState("");

  // 任意（URLパラメータから初期値を設定）
  const [date, setDate] = useState<string | null>(initialDate || null);
  const [openTime, setOpenTime] = useState<string | null>(null);
  const [startTime, setStartTime] = useState<string | null>(null);
  const [endTime, setEndTime] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [lineup, setLineup] = useState("");
  const [seller, setSeller] = useState<string | null>(null);
  const [ticketFee, setTicketFee] = useState("");
  const [drinkFee, setDrinkFee] = useState("");
  const [other, setOther] = useState("");
  const [status, setStatus] = useState<string | null>(null); // 選択肢の読み込み後に初期値を入れる
  const [relatedScheduleIds, setRelatedScheduleIds] = useState<number[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [canUseScheduleImport, setCanUseScheduleImport] = useState(false);

  // 自動入力はプレミアム契約中または無料トライアル中のユーザーだけに表示する。
  // 取得失敗時は通常フォームだけを表示し、権限のない機能が一瞬見えることも防ぐ。
  useEffect(() => {
    if (!isAuthenticated || Platform.OS !== "web") {
      setCanUseScheduleImport(false);
      return;
    }
    let active = true;
    authenticatedFetch(getApiUrl("/auth/plan-status"))
      .then(async (response) => {
        if (!response.ok) throw new Error(`status: ${response.status}`);
        return response.json();
      })
      .then((data) => {
        if (active) setCanUseScheduleImport(Boolean(data.is_paid_effective));
      })
      .catch((error) => {
        console.error("[New] Failed to load plan status:", error);
        if (active) setCanUseScheduleImport(false);
      });
    return () => { active = false; };
  }, [isAuthenticated]);

  const handleImportApply = (preview: {
    title: string | null; date: string | null; open: string | null; start: string | null;
    end: string | null; area: string | null; venue: string | null;
  }) => {
    if (preview.title) setTitle(preview.title);
    if (preview.date) setDate(preview.date);
    if (preview.open) setOpenTime(preview.open);
    if (preview.start) setStartTime(preview.start);
    if (preview.end) setEndTime(preview.end);
    if (preview.area) setArea(preview.area);
    if (preview.venue) setVenue(preview.venue);
    if (Platform.OS === "web") window.alert("入力候補をフォームに反映しました。内容をご確認ください。");
    else Alert.alert("自動入力", "入力候補をフォームに反映しました。内容をご確認ください。");
  };

  const handleSubmit = async () => {
    // 必須項目のチェック（targetはNULL許可のため除外）
    if (!title.trim() || !area || !venue.trim()) {
      Alert.alert("必須項目", "Title / Area / Venue は必須です。");
      return;
    }

    // 数値系のパース
    const ticketFeeNum = ticketFee ? Number(ticketFee) : undefined;
    const drinkFeeNum = drinkFee ? Number(drinkFee) : undefined;
    const otherNum = other.trim() ? Number(other) : null;

    if (ticketFee && Number.isNaN(ticketFeeNum)) {
      Alert.alert("入力エラー", "Ticket fee は数値で入力してください。");
      return;
    }
    if (drinkFee && Number.isNaN(drinkFeeNum)) {
      Alert.alert("入力エラー", "Drink fee は数値で入力してください。");
      return;
    }
    if (otherNum !== null && (!Number.isInteger(otherNum) || otherNum < -2147483648 || otherNum > 2147483647)) {
      Alert.alert("入力エラー", "その他は -2,147,483,648〜2,147,483,647 の整数で入力してください。");
      return;
    }

    const statusToSave = getStatusToSave(status, statuses, "live");
    if (!statusToSave) {
      const message = "ステータスを選択してください。";
      if (Platform.OS === "web") window.alert(message);
      else Alert.alert("必須項目", message);
      return;
    }

    const payload = {
      title: title.trim(),
      group: group || null, // 未選択の場合はnull（未入力時はtitleを使用）
      date: date || null,
      open: openTime || null,
      start: startTime || null,
      end: endTime || null,
      notes: notes ? notes.trim() : null,
      category: category || null,
      area: area,
      venue: venue.trim(),
      target: target || null, // NULL許可
      lineup: lineup ? lineup.trim() : null,
      seller: seller || null,
      ticket_fee: ticketFeeNum ?? null,
      drink_fee: drinkFeeNum ?? null,
      other: otherNum,
      status: statusToSave,
      related_schedule_ids: relatedScheduleIds.length > 0 ? relatedScheduleIds : null,
      is_public: true, // デフォルトは公開
    };

    try {
      setSubmitting(true);
      console.log("[CREATE] Creating schedule with payload:", payload);
      console.log("[CREATE] API URL:", getApiUrl("/schedules"));
      
      const res = await authenticatedFetch(getApiUrl("/schedules"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      console.log("[CREATE] Response status:", res.status);
      console.log("[CREATE] Response headers:", Object.fromEntries(res.headers.entries()));
      
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        console.error("[CREATE] Error response:", res.status, text);
        let errorMessage = `登録に失敗しました（status: ${res.status}）`;
        try {
          const errorJson = JSON.parse(text);
          if (errorJson.error) {
            errorMessage = errorJson.error;
          }
        } catch {
          // JSONパースに失敗した場合はデフォルトメッセージを使用
          if (text) {
            errorMessage = text;
          }
        }
        // Web環境ではwindow.alertを使用
        if (Platform.OS === "web") {
          window.alert(`エラー\n\n${errorMessage}`);
        } else {
          Alert.alert("エラー", errorMessage);
        }
        setSubmitting(false);
        return;
      }

      const created = await res.json().catch(async (e) => {
        console.error("[CREATE] Failed to parse JSON response:", e);
        const text = await res.text().catch(() => "");
        console.error("[CREATE] Response text:", text);
        throw new Error("サーバーからの応答を解析できませんでした");
      });
      
      console.log("[CREATE] Success:", created);
      
      // 成功メッセージを表示
      const successMessage = "予定を追加しました";
      if (Platform.OS === "web") {
        window.alert(successMessage);
        // 少し待ってから遷移（アラートが閉じるのを待つ）
        setTimeout(() => {
          if (created.user_seq) {
            router.push(`/live/${created.user_seq}`);
          } else {
            router.back();
          }
        }, 100);
      } else {
        Alert.alert("登録完了", successMessage, [
          {
            text: "OK",
            onPress: () => {
              if (created.user_seq) {
                router.push(`/live/${created.user_seq}`);
              } else {
                router.back();
              }
            },
          },
        ]);
      }
    } catch (e: any) {
      console.error("[CREATE] Exception:", e);
      const errorMessage = e.message || "通信に失敗しました。サーバーの状態を確認してください。";
      // Web環境ではwindow.alertを使用
      if (Platform.OS === "web") {
        window.alert(`エラー\n\n${errorMessage}`);
      } else {
        Alert.alert("エラー", errorMessage);
      }
    } finally {
      setSubmitting(false);
    }
  };

  // 認証状態の読み込み中、および未認証時（リダイレクト中）は何も表示しない
  if (isAuthLoading || !isAuthenticated) {
    return null;
  }

  return (
    <View style={styles.page}>
      <AppHeader active="archive" />
      <ScrollView contentContainerStyle={styles.pageContent}>
        <View style={styles.container}>
          <Text style={styles.eyebrow}>EVENT</Text>
          <Text style={styles.title}>{copyFrom ? "イベントを複製" : "新規イベント"}</Text>
          <Text style={styles.lead}>ライブの基本情報や費用を登録します。</Text>
          {!copyFrom && canUseScheduleImport && <ScheduleImportCard areas={areas} onApply={handleImportApply} />}
          <View style={styles.formCard}>

      {/* Text型 */}
      <Text style={styles.label}>
        タイトル <Text style={styles.required}>*</Text>
      </Text>
      <TextInput
        style={styles.input}
        value={title}
        onChangeText={setTitle}
      />

      <NotionSelect
        label="グループ"
        value={group}
        options={groups}
        onValueChange={setGroup}
        onOptionsChange={handleGroupsChange}
        placeholder="選択してください"
        optionType="GROUPS"
      />

      {/* Date/Time型 */}
      <NotionDatePicker
        label="日付"
        value={date}
        onValueChange={setDate}
        mode="date"
        placeholder="YYYY-MM-DD"
        required={true}
      />

      <NotionDatePicker
        label="開場"
        value={openTime}
        onValueChange={setOpenTime}
        mode="time"
        placeholder="HH:MM"
      />

      <NotionDatePicker
        label="開演"
        value={startTime}
        onValueChange={setStartTime}
        mode="time"
        placeholder="HH:MM"
      />

      <NotionDatePicker
        label="終演"
        value={endTime}
        onValueChange={setEndTime}
        mode="time"
        placeholder="HH:MM"
      />

      {/* Text型（複数行） */}
      <Text style={styles.label}>備考</Text>
      <TextInput
        style={[styles.input, styles.multiline]}
        value={notes}
        onChangeText={setNotes}
        multiline
      />

      {/* Select型 */}
      <NotionSelect
        label="カテゴリ"
        value={category}
        options={categories}
        onValueChange={setCategory}
        onOptionsChange={handleCategoriesChange}
        defaultOptions={optionsLoaded ? getDefaultOptions("CATEGORIES") : undefined}
        placeholder="選択してください"
        isCategory={true}
        optionType="CATEGORIES"
      />

      <NotionSelect
        label="エリア"
        value={area}
        options={areas}
        onValueChange={setArea}
        onOptionsChange={handleAreasChange}
        defaultOptions={optionsLoaded ? getDefaultOptions("AREAS") : undefined}
        placeholder="選択してください"
        required={true}
        isPrefecture={true}
        optionType="AREAS"
      />

      <Text style={styles.label}>
        会場 <Text style={styles.required}>*</Text>
      </Text>
      <TextInput
        style={styles.input}
        value={venue}
        onChangeText={setVenue}
      />

      <NotionMultiSelect
        label="出演者"
        value={lineup}
        options={lineupOptions}
        onValueChange={setLineup}
        onOptionsChange={handleLineupOptionsChange}
        onOptionRenamed={(from, to) => setTarget((current) => (current === from ? to : current))}
        placeholder="選択してください"
        sharedOptionsKey="TARGETS"
        optionType="TARGETS"
      />

      <NotionSelect
        label="お目当て"
        value={target}
        options={targets}
        onValueChange={setTarget}
        placeholder="選択してください"
      />

      <NotionSelect
        label="販売元"
        value={seller}
        options={sellers}
        onValueChange={setSeller}
        onOptionsChange={handleSellersChange}
        defaultOptions={optionsLoaded ? getDefaultOptions("SELLERS") : undefined}
        placeholder="選択してください"
        optionType="SELLERS"
      />

      {/* Number型 */}
      <Text style={styles.label}>チケット代</Text>
      <TextInput
        style={styles.input}
        value={ticketFee}
        onChangeText={setTicketFee}
        keyboardType="numeric"
      />

      <Text style={styles.label}>ドリンク代</Text>
      <TextInput
        style={styles.input}
        value={drinkFee}
        onChangeText={setDrinkFee}
        keyboardType="numeric"
      />

      <Text style={styles.label}>その他</Text>
      <TextInput
        style={styles.input}
        value={other}
        onChangeText={setOther}
        keyboardType="numeric"
      />

      <NotionSelect
        label="ステータス"
        value={status}
        options={statuses}
        onValueChange={setStatus}
        onOptionsChange={handleStatusesChange}
        defaultOptions={optionsLoaded ? getDefaultOptions("STATUSES") : undefined}
        placeholder="選択してください"
        optionType="STATUSES"
      />

      {/* Relation型 */}
      <NotionRelation
        label="関連スケジュール"
        value={relatedScheduleIds}
        onValueChange={setRelatedScheduleIds}
        placeholder="関連スケジュールを選択"
      />

      <TouchableOpacity
        style={[styles.button, submitting && styles.buttonDisabled]}
        onPress={handleSubmit}
        disabled={submitting}
      >
        <Text style={styles.buttonText}>
          {submitting ? "保存中..." : "保存"}
        </Text>
      </TouchableOpacity>
          </View>
        </View>
        <PublicFooter />
      </ScrollView>
    </View>
  );
}

const getStyles = (colors: ThemeColors) => StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.surfaceAlt },
  pageContent: { flexGrow: 1 },
  container: {
    paddingTop: 32,
    paddingHorizontal: 24,
    paddingBottom: 56,
    maxWidth: 960,
    alignSelf: "center",
    width: "100%",
  },
  eyebrow: { color: colors.accent, fontSize: 11, fontWeight: "800", letterSpacing: 1.8, marginBottom: 7 },
  title: {
    fontSize: 36,
    fontWeight: "800",
    color: colors.ink,
    marginBottom: 8,
  },
  lead: { color: colors.muted, fontSize: 14, marginBottom: 24 },
  formCard: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 16, padding: 28, shadowColor: '#2E1065', shadowOpacity: 0.06, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } },
  label: {
    fontSize: 13,
    fontWeight: "700",
    color: colors.ink,
    marginBottom: 7,
  },
  required: {
    color: "#d93025",
  },
  input: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 14,
    color: colors.ink,
    minHeight: 46,
    marginBottom: 18,
  },
  multiline: {
    height: 100,
    textAlignVertical: "top",
  },
  button: {
    marginTop: 32,
    backgroundColor: colors.accent,
    minHeight: 50,
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: "center",
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  buttonText: {
    color: colors.accentContrastText,
    fontSize: 14,
    fontWeight: "600",
  },
});
