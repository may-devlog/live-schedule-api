// app/stay/new.tsx
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useState, useRef } from "react";
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  Alert,
  ScrollView,
  Switch,
  Platform,
} from "react-native";
import { authenticatedFetch, getApiUrl } from "../../utils/api";
import { NotionSelect } from "../../components/notion-select";
import { NotionDatePicker } from "../../components/notion-date-picker";
import type { SelectOption } from "../../types/select-option";
import {
  getDefaultStayStatusOptions,
  loadStaySelectOptions,
  saveStaySelectOptions,
} from "../../utils/select-options-storage";
import { notifySaveError } from "../../utils/option-save-error";
import { getInitialStatus, getStatusToSave } from "../../utils/status-group";
import { useEffect } from "react";
import { NotionRelation } from "../../components/notion-relation";
import type { Schedule } from "../HomeScreen";
import { AppHeader, PublicFooter } from "../../components/GenBGTBrand";
import { useTheme, type ThemeColors } from "../../contexts/ThemeContext";

type Stay = {
  id: number;
  schedule_id: number;
  check_in: string;
  check_out: string;
  hotel_name: string;
  website?: string | null;
  fee: number;
  breakfast_flag: boolean;
  deadline?: string | null;
  penalty?: number | null;
  status: string;
};

export default function NewStayScreen() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const { scheduleId: initialScheduleId, scheduleSeq, copyFrom } = useLocalSearchParams<{
    scheduleId?: string;
    scheduleSeq?: string;
    copyFrom?: string;
  }>();
  const router = useRouter();

  const [scheduleId, setScheduleId] = useState<string | null>(initialScheduleId || null);
  const [allSchedules, setAllSchedules] = useState<Schedule[]>([]);
  const [statuses, setStatuses] = useState<SelectOption[]>([]);
  const [optionsLoaded, setOptionsLoaded] = useState(false); // 選択肢の読み込みが終わったか
  const [websiteOptions, setWebsiteOptions] = useState<SelectOption[]>([]);
  const [website, setWebsite] = useState<string | null>(null);
  useEffect(() => {
    const loadOptions = async () => {

      // 宿泊ステータスの選択肢はDB（stay_select_options）と同期する。
      // 未保存の場合のみ、初期表示用のデフォルトを返す（保存はしない）。
      // 0件はDB未保存(初回)と全件削除済みの両方であり得るため、レコードの
      // 存在有無(exists)を見て区別する
      const loadStayStatuses = async (): Promise<SelectOption[]> => {
        const statusesData = await loadStaySelectOptions("STATUS");
        if (statusesData.length > 0) {
          return statusesData;
        }
        try {
          const res = await authenticatedFetch(getApiUrl("/stay-select-options/STATUS"));
          if (res.ok) {
            const data = await res.json();
            if (!Array.isArray(data) && data.exists) {
              return [];
            }
          }
        } catch (error) {
          console.error("Error checking stay status existence:", error);
        }
        return getDefaultStayStatusOptions();
      };

      const statusesData = await loadStayStatuses();
      setStatuses(statusesData);
      setStatus((current) => current ?? getInitialStatus(statusesData, "stay"));
      setOptionsLoaded(true);
      
      // Website選択肢を取得
      try {
        const websiteData = await loadStaySelectOptions("WEBSITE");
        setWebsiteOptions(websiteData);
      } catch (e) {
        console.error("[NewStay] Failed to fetch website options:", e);
      }
    };
    loadOptions();
    
    // 全スケジュール一覧を取得（スケジュール選択用）
    const loadSchedules = async () => {
      try {
        const res = await authenticatedFetch(getApiUrl("/schedules"));
        if (res.ok) {
          const data: Schedule[] = await res.json();
          setAllSchedules(data);
        }
      } catch (e) {
        console.error("[NewStay] Failed to fetch schedules:", e);
      }
    };
    loadSchedules();
  }, []);

  // 既存データを複製する場合の読み込み
  useEffect(() => {
    if (!copyFrom) {
      isInitialLoad.current = false;
      return;
    }

    const loadStayForCopy = async () => {
      try {
        const res = await authenticatedFetch(getApiUrl(`/stay/${copyFrom}`));
        if (!res.ok) {
          console.warn("Stay not found for copy:", copyFrom);
          isInitialLoad.current = false;
          return;
        }
        const data: Stay = await res.json();

        // checkInを設定（handleCheckInChangeを使わず直接設定して、デフォルト値設定をスキップ）
        setCheckIn(data.check_in || null);
        setCheckOut(data.check_out || null);
        setHotelName(data.hotel_name || "");
        setWebsite(data.website || null);
        setFee(data.fee.toString());
        setBreakfastFlag(data.breakfast_flag);
        setDeadline(data.deadline || null);
        if (data.deadline) {
          deadlineManuallySet.current = true; // 既存データがある場合は手動設定済みとみなす
        }
        setPenalty(data.penalty?.toString() || "");
        setStatus(data.status || "Keep");
        // scheduleIdも設定（もし指定されていなければ）
        if (!scheduleId && data.schedule_id) {
          setScheduleId(data.schedule_id.toString());
        }
        isInitialLoad.current = false;
      } catch (e: any) {
        console.error("Error loading stay for copy:", e);
        isInitialLoad.current = false;
      }
    };

    loadStayForCopy();
  }, [copyFrom, scheduleId]);

  // scheduleIdが渡された場合、スケジュール情報を取得してチェックインをデフォルト値に設定
  useEffect(() => {
    if (!scheduleId || copyFrom || allSchedules.length === 0) {
      // スケジュール一覧が取得済みで、scheduleIdがない場合、isInitialLoadをfalseに設定
      if (allSchedules.length > 0 && !scheduleId && !copyFrom) {
        isInitialLoad.current = false;
      }
      return; // 複製の場合、またはスケジュール一覧が未取得の場合はスキップ
    }

    // 既にチェックインが設定されている場合はスキップ（無限ループを防ぐ）
    if (checkIn) {
      isInitialLoad.current = false;
      return;
    }

    // 全スケジュール一覧から該当するスケジュールを検索
    const schedule = allSchedules.find((s) => s.id.toString() === scheduleId);
    // チェックインをライブ当日の15:00に設定
    if (schedule?.date) {
      const checkInDateTime = `${schedule.date} 15:00`;
      setCheckIn(checkInDateTime);
      
      // チェックアウトをライブ予定の翌日の朝10:00に設定
      const liveDate = new Date(schedule.date);
      liveDate.setDate(liveDate.getDate() + 1); // 翌日
      const year = liveDate.getFullYear();
      const month = String(liveDate.getMonth() + 1).padStart(2, "0");
      const day = String(liveDate.getDate()).padStart(2, "0");
      const checkOutDateTime = `${year}-${month}-${day} 10:00`;
      setCheckOut(checkOutDateTime);
      
      // 取消期限をチェックインの日付0:00に設定
      const defaultDeadline = getCheckInDateAtMidnight(checkInDateTime);
      if (defaultDeadline) {
        setDeadline(defaultDeadline);
      }
      
      isInitialLoad.current = false;
    }
  }, [scheduleId, copyFrom, allSchedules]); // checkInを依存配列から削除して無限ループを防ぐ

  const handleStatusesChange = async (newStatuses: SelectOption[], saved = false) => {
    try {
      if (!saved) await saveStaySelectOptions("STATUS", newStatuses, statuses);
      setStatuses(newStatuses);
      return true;
    } catch (error) {
      console.error("Error saving stay statuses:", error);
      notifySaveError(error);
      return false;
    }
  };

  const handleWebsiteOptionsChange = async (newOptions: SelectOption[], saved = false) => {
    try {
      if (!saved) await saveStaySelectOptions("WEBSITE", newOptions, websiteOptions);
      setWebsiteOptions(newOptions);
      return true;
    } catch (error) {
      console.error("Failed to save website options:", error);
      notifySaveError(error);
      return false;
    }
  };

  // 日付文字列をDateオブジェクトに変換するヘルパー関数
  const parseDateTime = (dateTimeStr: string): Date | null => {
    try {
      const [datePart, timePart] = dateTimeStr.split(" ");
      if (datePart && timePart) {
        const [year, month, day] = datePart.split("-").map(Number);
        const [hours, minutes] = timePart.split(":").map(Number);
        if (year && month && day && hours !== undefined && minutes !== undefined) {
          return new Date(year, month - 1, day, hours, minutes, 0, 0);
        }
      }
    } catch {
      // ignore
    }
    return null;
  };

  // チェックインの日付を0:00に設定した日時文字列を取得
  const getCheckInDateAtMidnight = (checkInStr: string | null): string | null => {
    if (!checkInStr) return null;
    const date = parseDateTime(checkInStr);
    if (!date) return null;
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day} 00:00`;
  };

  // チェックイン変更ハンドラー：デフォルト値設定をここで処理
  const handleCheckInChange = (value: string | null) => {
    setCheckIn(value);
    
    // 初回ロード時はスキップ（既存データから設定されるため）
    if (isInitialLoad.current) return;
    
    // ユーザーが手動で設定した場合はスキップ
    if (deadlineManuallySet.current) return;
    
    // checkInが有効な値でない場合はスキップ
    if (!value || typeof value !== 'string') return;
    
    // 既にdeadlineが設定されている場合はスキップ
    if (deadline !== null && deadline !== undefined) return;
    
    // checkInが入力されている場合のみデフォルト値を設定
    const defaultDeadline = getCheckInDateAtMidnight(value);
    if (defaultDeadline) {
      setDeadline(defaultDeadline);
    }
  };

  // キャンセル期限日時のバリデーション
  const handleDeadlineChange = (value: string | null) => {
    setDeadlineError(null);
    
    // ユーザーが手動で変更したことを記録
    deadlineManuallySet.current = true;
    
    if (!value) {
      setDeadline(value);
      return;
    }

    if (!checkIn) {
      setDeadline(value);
      return;
    }

    const deadlineDate = parseDateTime(value);
    const checkInDate = parseDateTime(checkIn);

    if (!deadlineDate || !checkInDate) {
      setDeadline(value);
      return;
    }

    // キャンセル期限日時がチェックインより後の場合はエラー（値は設定しない）
    if (deadlineDate > checkInDate) {
      setDeadlineError("取消料発生日時はチェックインより前の日時に設定してください。");
      return;
    }

    setDeadline(value);
  };

  const [checkIn, setCheckIn] = useState<string | null>(null);
  const [checkOut, setCheckOut] = useState<string | null>(null);
  const [hotelName, setHotelName] = useState("");
  const [fee, setFee] = useState("");
  const [breakfastFlag, setBreakfastFlag] = useState(false);
  const [deadline, setDeadline] = useState<string | null>(null);
  const [deadlineError, setDeadlineError] = useState<string | null>(null);
  const [penalty, setPenalty] = useState("");
  const [status, setStatus] = useState<string | null>(null); // 選択肢の読み込み後に初期値を入れる
  const [submitting, setSubmitting] = useState(false);
  const isInitialLoad = useRef(true);
  const deadlineManuallySet = useRef(false); // ユーザーが手動で設定したかどうか

  const handleSubmit = async () => {
    if (!scheduleId || scheduleId === "undefined" || scheduleId === "null") {
      Alert.alert("エラー", "スケジュールを選択してください。");
      return;
    }
    if (!checkIn || !checkOut || !hotelName.trim()) {
      Alert.alert("必須項目", "Check-in / Check-out / Hotel は必須です。");
      return;
    }

    // キャンセル期限日時のバリデーション
    if (deadline && checkIn) {
      const deadlineDate = parseDateTime(deadline);
      const checkInDate = parseDateTime(checkIn);
      if (deadlineDate && checkInDate && deadlineDate > checkInDate) {
        Alert.alert("入力エラー", "取消料発生日時はチェックインより前の日時に設定してください。");
        setDeadlineError("取消料発生日時はチェックインより前の日時に設定してください。");
        return;
      }
    }

    const feeNum = fee ? Number(fee) : NaN;
    if (Number.isNaN(feeNum)) {
      Alert.alert("入力エラー", "Fee は数値で入力してください。");
      return;
    }
    const penaltyNum = penalty ? Number(penalty) : undefined;
    if (penalty && Number.isNaN(penaltyNum)) {
      Alert.alert("入力エラー", "Penalty は数値で入力してください。");
      return;
    }

    const statusToSave = getStatusToSave(status, statuses, "stay");
    if (!statusToSave) {
      const message = "ステータスを選択してください。";
      if (Platform.OS === "web") window.alert(message);
      else Alert.alert("必須項目", message);
      return;
    }

    const payload = {
      schedule_id: Number(scheduleId),
      check_in: checkIn,
      check_out: checkOut,
      hotel_name: hotelName.trim(),
      website: website || null,
      fee: feeNum,
      breakfast_flag: breakfastFlag,
      deadline: deadline || null,
      penalty: penaltyNum ?? null,
      status: statusToSave,
    };

    try {
      setSubmitting(true);
      const res = await authenticatedFetch(getApiUrl("/stay"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        console.error("CREATE STAY ERROR:", res.status, text);
        console.error("CREATE STAY PAYLOAD:", JSON.stringify(payload, null, 2));
        const errorMessage = `宿泊の登録に失敗しました（status: ${res.status}）\n\n詳細: ${text}`;
        if (Platform.OS === "web") {
          window.alert(`エラー\n\n${errorMessage}`);
        } else {
          Alert.alert("エラー", errorMessage);
        }
        return;
      }

      const created = await res.json();
      const successMessage = copyFrom ? "宿泊情報を複製しました。" : "宿泊情報を登録しました。";
      // リダイレクト先のuser_seqを決定する。scheduleId（内部id）がURLのscheduleSeqと一致しない
      // 場合（NotionRelationで別のスケジュールを選び直した場合など）に備え、allSchedulesから
      // 現在選択中のscheduleIdに対応するuser_seqを優先して使う
      const selectedSchedule = allSchedules.find((s) => s.id.toString() === scheduleId);
      const targetSeq = selectedSchedule?.user_seq ?? (scheduleSeq ? Number(scheduleSeq) : null);
      if (Platform.OS === "web") {
        window.alert(`登録完了\n\n${successMessage}`);
        if (targetSeq != null) {
          router.push(`/live/${targetSeq}`);
        } else {
          router.push("/");
        }
      } else {
        Alert.alert("登録完了", successMessage, [
          {
            text: "OK",
            onPress: () => {
              if (targetSeq != null) {
                router.push(`/live/${targetSeq}`);
              } else {
                router.push("/");
              }
            },
          },
        ]);
      }
    } catch (e: any) {
      console.log("CREATE STAY EXCEPTION:", e);
      const errorMessage = e.message || "通信に失敗しました。サーバーの状態を確認してください。";
      if (Platform.OS === "web") {
        window.alert(`エラー\n\n${errorMessage}`);
      } else {
        Alert.alert("エラー", errorMessage);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <View style={styles.page}>
      <AppHeader active="archive" />
      <ScrollView contentContainerStyle={styles.pageContent}>
        <View style={styles.container}>
        <TouchableOpacity style={styles.backLink} onPress={() => router.back()}><Text style={styles.backLinkText}>← イベント詳細に戻る</Text></TouchableOpacity>
        <Text style={styles.eyebrow}>STAY</Text>
        <Text style={styles.title}>{copyFrom ? "宿泊を複製" : "新規宿泊"}</Text>
        <Text style={styles.lead}>ホテルやチェックイン情報を登録します。</Text>
        <View style={styles.formCard}>

      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Schedule</Text>
        </View>
        <NotionRelation
          label=""
          value={scheduleId ? [Number(scheduleId)] : []}
          onValueChange={(ids) => {
            setScheduleId(ids.length > 0 ? ids[0].toString() : null);
          }}
          singleSelect={true}
          placeholder="↗ スケジュールにリンク"
          changeButtonLabel="↻ 親スケジュールを変更"
          hideSelectedCards={false}
        />
      </View>

      <NotionDatePicker
        label="チェックイン"
        value={checkIn}
        onValueChange={handleCheckInChange}
        mode="datetime"
        placeholder="YYYY-MM-DD HH:MM"
        required={true}
      />

      <NotionDatePicker
        label="チェックアウト"
        value={checkOut}
        onValueChange={setCheckOut}
        mode="datetime"
        placeholder="YYYY-MM-DD HH:MM"
        required={true}
      />

      <Text style={styles.label}>
        ホテル名 <Text style={styles.required}>*</Text>
      </Text>
      <TextInput
        style={styles.input}
        value={hotelName}
        onChangeText={setHotelName}
      />

      <NotionSelect
        label="予約サイト"
        value={website}
        options={websiteOptions}
        onValueChange={setWebsite}
        onOptionsChange={handleWebsiteOptionsChange}
        placeholder="選択してください"
        stayOptionType="WEBSITE"
      />

      <Text style={styles.label}>
        宿泊費 <Text style={styles.required}>*</Text>
      </Text>
      <TextInput
        style={styles.input}
        value={fee}
        onChangeText={setFee}
        keyboardType="numeric"
      />

      <View style={styles.flagRow}>
        <Text style={styles.label}>朝食</Text>
        <Switch value={breakfastFlag} onValueChange={setBreakfastFlag} trackColor={{ false: "#D9D4E2", true: "#C4B5FD" }} thumbColor={breakfastFlag ? colors.accent : "#FFFFFF"} />
      </View>

      <NotionDatePicker
        label="取消料発生日時"
        value={deadline}
        onValueChange={handleDeadlineChange}
        mode="datetime"
        placeholder="YYYY-MM-DD HH:MM"
        maxDate={checkIn}
      />
      {deadlineError && (
        <Text style={styles.errorText}>{deadlineError}</Text>
      )}

      <Text style={styles.label}>取消料 (%)</Text>
      <TextInput
        style={styles.input}
        value={penalty}
        onChangeText={setPenalty}
        keyboardType="numeric"
      />

      <NotionSelect
        label="ステータス"
        value={status}
        options={statuses}
        onValueChange={setStatus}
        onOptionsChange={handleStatusesChange}
        defaultOptions={optionsLoaded ? getDefaultStayStatusOptions() : undefined}
        placeholder="選択してください"
        stayOptionType="STATUS"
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
  header: {
    paddingHorizontal: 24,
    paddingTop: 48,
    paddingBottom: 16,
    backgroundColor: "#ffffff",
    borderBottomWidth: 1,
    borderBottomColor: "#e9e9e7",
  },
  container: {
    paddingTop: 32,
    paddingHorizontal: 24,
    paddingBottom: 56,
    maxWidth: 960,
    alignSelf: "center",
    width: "100%",
  },
  backLink: { alignSelf: "flex-start", paddingVertical: 8, marginBottom: 16 },
  backLinkText: { color: colors.accentDark, fontSize: 14, fontWeight: "700" },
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
    fontSize: 12,
    fontWeight: "600",
    color: "#37352f",
    marginTop: 16,
    marginBottom: 6,
  },
  required: {
    color: "#d93025",
  },
  value: {
    fontSize: 14,
    color: "#37352f",
    marginTop: 2,
    marginBottom: 16,
  },
  input: {
    backgroundColor: "#ffffff",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 9,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 14,
    color: "#37352f",
    minHeight: 46,
    marginBottom: 16,
  },
  flagRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 16,
    paddingVertical: 8,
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
  section: {
    marginTop: 24,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: "600",
    color: "#37352f",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  errorText: {
    fontSize: 12,
    color: "#d93025",
    marginTop: 4,
    marginBottom: 8,
  },
});
