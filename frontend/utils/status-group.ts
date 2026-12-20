// ステータスの選択肢を分ける4つの枠（保留・予約済み・終了・キャンセル）の共通処理
import type { SelectOption, StatusGroup } from "../types/select-option";
import { sortByOrder } from "../types/select-option";

// ライブと宿泊では使う枠が異なる（宿泊に「保留」は無い）
export type StatusKind = "live" | "stay";

export const STATUS_GROUP_LABELS: Record<StatusGroup, string> = {
  pending: "保留",
  booked: "予約済み",
  done: "終了",
  canceled: "キャンセル",
};

const STATUS_GROUPS: Record<StatusKind, StatusGroup[]> = {
  live: ["pending", "booked", "done", "canceled"],
  stay: ["booked", "done", "canceled"],
};

// 枠が保存されていない選択肢は、名前から枠を判断する
const GROUP_BY_LABEL: Record<string, StatusGroup> = {
  Pending: "pending",
  Keep: "booked",
  Done: "done",
  Canceled: "canceled",
};

export function getStatusGroups(kind: StatusKind): StatusGroup[] {
  return STATUS_GROUPS[kind];
}

// 選択肢の枠を返す。判断できない場合は先頭の枠（ライブは保留、宿泊は予約済み）
export function getStatusGroup(option: SelectOption, kind: StatusKind): StatusGroup {
  const groups = STATUS_GROUPS[kind];
  // 空文字など無効な枠は、サーバーと同じく名前から判断する
  const isValid = option.group !== undefined && STATUS_GROUPS.live.includes(option.group);
  const group = isValid ? option.group : GROUP_BY_LABEL[option.label.trim()];
  return group && groups.includes(group) ? group : groups[0];
}

// この名前を使うデータがキャンセル扱いになるか。サーバー（status_group.rsのis_canceled）と同じ規則で判定する
// 完全に一致する選択肢を優先し、無ければ前後の空白を除いて一致する選択肢、それも無ければ名前から判断する
// 候補の枠が割れていれば、キャンセルとしない
export function isCanceledLabel(label: string, options: SelectOption[], kind: StatusKind): boolean {
  const exact = options.filter((opt) => opt.label === label);
  const matched = exact.length > 0 ? exact : options.filter((opt) => opt.label.trim() === label.trim());
  return (matched.length > 0 ? matched : [{ label }]).every((opt) => getStatusGroup(opt, kind) === "canceled");
}

// すべての選択肢に枠を設定し、枠の順・枠の中の並び順でorderを0から振り直す
export function normalizeStatusOptions(options: SelectOption[], kind: StatusKind): SelectOption[] {
  const sorted = sortByOrder(options).map((opt) => ({ ...opt, group: getStatusGroup(opt, kind) }));
  return STATUS_GROUPS[kind]
    .flatMap((group) => sorted.filter((opt) => opt.group === group))
    .map((opt, i) => ({ ...opt, order: i }));
}

// 新規作成時の初期値。先頭の枠にある最初の選択肢（枠が空ならnull）
export function getInitialStatus(options: SelectOption[], kind: StatusKind): string | null {
  const first = normalizeStatusOptions(options, kind)[0];
  return first && first.group === STATUS_GROUPS[kind][0] ? first.label : null;
}

// 一覧や共有ページで隠すライブか。is_canceledを返さない古いサーバーでは名前で判断する
export function isCanceledSchedule(schedule: { status: string; is_canceled?: boolean }): boolean {
  return schedule.is_canceled ?? schedule.status === "Canceled";
}

// 保存するステータスを返す。未選択なら初期値を使い、それも無ければnull（選択してもらう必要がある）
// 選択肢の読み込みが終わるまではoptionsが空のため、未選択のままでは保存できない
export function getStatusToSave(
  status: string | null,
  options: SelectOption[],
  kind: StatusKind
): string | null {
  return status || getInitialStatus(options, kind);
}
