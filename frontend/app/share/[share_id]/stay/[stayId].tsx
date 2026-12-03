import { ShareModerationActions } from '../../../../components/ShareModerationActions';
// app/share/[share_id]/stay/[stayId].tsx - 共有ページ用の宿泊詳細画面（閲覧専用）
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, ActivityIndicator, ScrollView, RefreshControl, Platform } from "react-native";
import { authenticatedFetch, getApiUrl } from "../../../../utils/api";
import { NotionProperty, NotionPropertyBlock } from "../../../../components/notion-property";
import { NotionTag } from "../../../../components/notion-tag";
import { PublicFooter, PublicHeader } from "../../../../components/GenBGTBrand";
import { AppTabBar } from "../../../../components/AppTabBar";
import { ScheduleLinkCard } from "../../../../components/ScheduleLinkCard";
import type { SelectOption } from "../../../../types/select-option";
import { loadStaySelectOptions } from "../../../../utils/select-options-storage";
import { BooleanSelectDisplay } from "../../../../components/boolean-select-display";
import { shareScheduleHref } from "../../../../utils/public-schedule-links";
import type { PublicSchedule, PublicStay } from "../../../../types/public-schedule";
import { useTheme, type ThemeColors } from "../../../../contexts/ThemeContext";

export default function SharedStayDetailScreen() {
  const { share_id, stayId } = useLocalSearchParams<{ share_id: string; stayId: string }>();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const [stay, setStay] = useState<PublicStay | null>(null);
  const [schedule, setSchedule] = useState<PublicSchedule | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [touchStartY, setTouchStartY] = useState<number | null>(null);
  const [pullDistance, setPullDistance] = useState(0);
  const [websiteOptions, setWebsiteOptions] = useState<SelectOption[]>([]);

  const fetchStay = async () => {
    if (!stayId || !share_id) return;
    
    try {
      setLoading(true);
      setError(null);
      const res = await authenticatedFetch(getApiUrl(`/share/${share_id}/stay/${stayId}`));
      if (!res.ok) {
        if (res.status === 404) {
          throw new Error("Stay not found");
        }
        throw new Error(`status: ${res.status}`);
      }
      const data: PublicStay = await res.json();
      setStay(data);

      // スケジュール情報を取得
      if (data.schedule_id) {
        try {
          const scheduleRes = await authenticatedFetch(getApiUrl(`/share/${share_id}/schedules/${data.schedule_id}`));
          if (scheduleRes.ok) {
            const scheduleData: PublicSchedule = await scheduleRes.json();
            setSchedule(scheduleData);
          }
        } catch (e) {
          console.error("[SharedStayDetail] Failed to fetch schedule:", e);
        }
      }
      
      // Website選択肢を取得（共有用エンドポイントを使用）
      try {
        const websiteData = await loadStaySelectOptions("WEBSITE", share_id);
        console.log("[SharedStayDetail] Website options loaded:", websiteData);
        console.log("[SharedStayDetail] Stay website value:", data.website);
        setWebsiteOptions(websiteData);
      } catch (e) {
        console.error("[SharedStayDetail] Failed to load website options:", e);
      }
    } catch (e: any) {
      setError(e.message ?? "Unknown error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStay();
  }, [stayId, share_id]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await fetchStay();
    } finally {
      setRefreshing(false);
    }
  };

  if (loading) {
    return (
      <View style={styles.container}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  if (error) {
    return (
      <View style={styles.container}>
        <Text style={styles.errorText}>エラー: {error}</Text>
      </View>
    );
  }

  if (!stay) {
    return (
      <View style={styles.container}>
        <Text style={styles.errorText}>Stay not found</Text>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <PublicHeader active="archive" homePath={`/share/${share_id}`} archivePath={`/share/${share_id}/year/${new Date().getFullYear()}`} />
      <ScrollView 
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          Platform.OS !== 'web' ? (
            <RefreshControl 
              refreshing={refreshing} 
              onRefresh={onRefresh}
              tintColor={Platform.OS === 'ios' ? colors.muted : undefined}
              colors={Platform.OS === 'android' ? [colors.muted] : undefined}
            />
          ) : undefined
        }
        scrollEnabled={true}
        nestedScrollEnabled={Platform.OS === 'web'}
        onTouchStart={(e) => {
          const touch = e.nativeEvent.touches[0];
          if (touch) {
            setTouchStartY(touch.pageY);
          }
        }}
        onTouchMove={(e) => {
          if (touchStartY !== null) {
            const touch = e.nativeEvent.touches[0];
            if (touch) {
              const distance = touch.pageY - touchStartY;
              if (distance > 0) {
                setPullDistance(distance);
              }
            }
          }
        }}
        onTouchEnd={() => {
          if (pullDistance > 100 && !refreshing) {
            onRefresh();
          }
          setTouchStartY(null);
          setPullDistance(0);
        }}
        scrollEventThrottle={16}
      >
        <View style={styles.detailContent}>
        {/* [Stay Info] */}
        <NotionPropertyBlock title="宿泊情報" collapsibleOnMobile={false}>
          <NotionProperty
            label="チェックイン"
            value={formatDateValue(stay.check_in)}
          />
          <NotionProperty
            label="チェックアウト"
            value={formatDateValue(stay.check_out)}
          />
          <NotionProperty label="予約サイト">
            {stay.website ? (() => {
              const websiteOption = websiteOptions.find(opt => opt.label === stay.website);
              console.log("[SharedStayDetail] Rendering Website:", {
                stayWebsite: stay.website,
                websiteOptions: websiteOptions,
                foundOption: websiteOption,
                color: websiteOption?.color || "#E5E7EB"
              });
              return (
                <NotionTag
                  label={stay.website}
                  color={websiteOption?.color || "#E5E7EB"}
                />
              );
            })() : undefined}
          </NotionProperty>
          <NotionProperty
            label="宿泊費"
            value={formatCurrency(stay.fee)}
          />
          <NotionProperty label="朝食">
            <BooleanSelectDisplay value={stay.breakfast_flag} />
          </NotionProperty>
          <NotionProperty
            label="取消料発生日時"
            value={
              stay.deadline && stay.deadline.trim().length > 0
                ? formatDateValue(stay.deadline)
                : undefined
            }
          />
          <NotionProperty
            label="取消料"
            value={
              stay.penalty !== null && stay.penalty !== undefined
                ? `${stay.penalty}%`
                : undefined
            }
          />
          <NotionProperty label="ステータス">
            {stay.status ? (() => {
              // ステータス色を取得（Canceled: グレー、Keep: 青、Done: 緑）
              const STATUS_COLORS: Record<string, string> = {
                Canceled: "#E5E7EB", // gray
                Keep: "#BFDBFE",     // blue
                Done: "#D1FAE5",     // green
              };
              const statusColor = STATUS_COLORS[stay.status] || "#E5E7EB";
              return (
                <NotionTag
                  label={stay.status}
                  color={statusColor}
                />
              );
            })() : undefined}
          </NotionProperty>
        </NotionPropertyBlock>

        {/* [Schedule Link] 閲覧専用: リンク先の変更はできない */}
        {schedule && (
          <View style={styles.section}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Schedule</Text>
            </View>
            <ScheduleLinkCard
              date={schedule.date}
              title={schedule.title}
              area={schedule.area}
              onPress={() => router.push(shareScheduleHref(share_id, schedule))}
            />
          </View>
        )}
        </View>
        <PublicFooter />
        <ShareModerationActions shareId={share_id} />
      </ScrollView>
      <AppTabBar active="archive" homePath={`/share/${share_id}`} archivePath={`/share/${share_id}/year/${new Date().getFullYear()}`} />
    </View>
  );
}

function formatCurrency(value: number): string {
  return `¥${value.toLocaleString("ja-JP")}`;
}

function formatDateValue(value: string): string {
  return value.replace(/^(\d{4})-(\d{2})-(\d{2})/, "$1.$2.$3");
}

const getStyles = (colors: ThemeColors) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scrollContent: {
    flexGrow: 1,
  },
  detailContent: {
    padding: 24,
    paddingBottom: 32,
    maxWidth: 900,
    alignSelf: "center",
    width: "100%",
  },
  errorText: {
    color: "#C2414B",
    marginVertical: 8,
    fontSize: 14,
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
    color: colors.muted,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
});
