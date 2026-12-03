import { ShareModerationActions } from '../../../../components/ShareModerationActions';
// app/share/[share_id]/traffic/[trafficId].tsx - 共有ページ用の交通詳細画面（閲覧専用）
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, ActivityIndicator, ScrollView, RefreshControl, Platform } from "react-native";
import { authenticatedFetch, getApiUrl } from "../../../../utils/api";
import { NotionTag } from "../../../../components/notion-tag";
import { NotionProperty, NotionPropertyBlock } from "../../../../components/notion-property";
import { getOptionColor } from "../../../../utils/get-option-color";
import { PublicFooter, PublicHeader } from "../../../../components/GenBGTBrand";
import { AppTabBar } from "../../../../components/AppTabBar";
import { ScheduleLinkCard } from "../../../../components/ScheduleLinkCard";
import { BooleanSelectDisplay } from "../../../../components/boolean-select-display";
import { shareScheduleHref } from "../../../../utils/public-schedule-links";
import type { PublicSchedule, PublicTraffic } from "../../../../types/public-schedule";
import { useTheme, type ThemeColors } from "../../../../contexts/ThemeContext";

export default function SharedTrafficDetailScreen() {
  const { share_id, trafficId } = useLocalSearchParams<{ share_id: string; trafficId: string }>();
  const router = useRouter();
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const [traffic, setTraffic] = useState<PublicTraffic | null>(null);
  const [schedule, setSchedule] = useState<PublicSchedule | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [touchStartY, setTouchStartY] = useState<number | null>(null);
  const [pullDistance, setPullDistance] = useState(0);
  const [transportationColor, setTransportationColor] = useState<string | null>(null);

  const fetchTraffic = async () => {
    if (!trafficId || !share_id) return;
      try {
        setLoading(true);
        setError(null);
        const res = await authenticatedFetch(getApiUrl(`/share/${share_id}/traffic/${trafficId}`));
        if (!res.ok) {
          if (res.status === 404) {
            throw new Error("Traffic not found");
          }
          throw new Error(`status: ${res.status}`);
        }
        const data: PublicTraffic = await res.json();
        setTraffic(data);

        // スケジュール情報を取得
        if (data.schedule_id) {
          try {
            const scheduleRes = await authenticatedFetch(getApiUrl(`/share/${share_id}/schedules/${data.schedule_id}`));
            if (scheduleRes.ok) {
              const scheduleData: PublicSchedule = await scheduleRes.json();
              setSchedule(scheduleData);
            }
          } catch (e) {
            console.error("[SharedTrafficDetail] Failed to fetch schedule:", e);
          }
        }
        
        // Transportationの色情報を取得
        if (data.transportation) {
          const color = await getOptionColor(data.transportation, "TRANSPORTATIONS");
          setTransportationColor(color);
        }
      } catch (e: any) {
        setError(e.message ?? "Unknown error");
      } finally {
        setLoading(false);
      }
  };

  useEffect(() => {
    fetchTraffic();
  }, [trafficId, share_id]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await fetchTraffic();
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

  if (!traffic) {
    return (
      <View style={styles.container}>
        <Text style={styles.errorText}>Traffic not found</Text>
      </View>
    );
  }

  const title = traffic.return_flag
    ? `${traffic.from} ↔︎ ${traffic.to}`
    : `${traffic.from} ⇨ ${traffic.to}`;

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
        {/* タイトル */}
        <View style={styles.titleHeader}>
          <Text style={styles.mainTitle}>
            {title}
          </Text>
        </View>

        {/* [Traffic Info] */}
        <NotionPropertyBlock title="交通情報" collapsibleOnMobile={false}>
          <NotionProperty
            label="利用日"
            value={formatDateValue(traffic.date)}
          />
          <NotionProperty
            label="利用順"
            value={traffic.order.toString()}
          />
          <NotionProperty label="交通手段">
            {traffic.transportation ? (
              <NotionTag label={traffic.transportation} color={transportationColor || undefined} />
            ) : (
              <Text style={styles.emptyValue}>-</Text>
            )}
          </NotionProperty>
          <NotionProperty
            label="出発地"
            value={traffic.from}
          />
          <NotionProperty
            label="到着地"
            value={traffic.to}
          />
          <NotionProperty
            label="備考"
            value={
              traffic.notes && traffic.notes.trim().length > 0
                ? traffic.notes
                : undefined
            }
          />
          <NotionProperty
            label="運賃"
            value={formatCurrency(traffic.fare)}
          />
          <NotionProperty
            label="消費マイル"
            value={
              traffic.miles !== null && traffic.miles !== undefined
                ? traffic.miles.toString()
                : undefined
            }
          />
          <NotionProperty label="往復フラグ">
            <BooleanSelectDisplay value={traffic.return_flag} />
          </NotionProperty>
          <NotionProperty label="予約開始日時" value={traffic.reservation_start_at || undefined} />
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
  titleHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 24,
    gap: 16,
  },
  mainTitle: {
    fontSize: 40,
    fontWeight: "700",
    color: colors.ink,
    lineHeight: 48,
    flex: 1,
  },
  emptyValue: {
    fontSize: 14,
    color: colors.muted,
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
