// 出演者の選択肢の親子関係（グループ）。親の名前をparentに、子を持つ選択肢のグループ名をgroupNameに持つ
// 階層は親・子・孫の3段まで。サーバー側のoption_parent.rsと同じ規則にすること
import { editOption, sortByOrder, type SelectOption } from "../types/select-option";

const MAX_DEPTH = 2; // 親を0としたときの、孫の深さ

// 一覧に無い親、循環、4段目以降を指すparentと、子がいない選択肢などの不要なgroupNameを外す
export function normalizeParents(options: SelectOption[]): SelectOption[] {
  const labels = new Set(options.map((opt) => opt.label));
  const parents = new Map(
    options.flatMap((opt) => (opt.parent?.trim() && labels.has(opt.parent) ? [[opt.label, opt.parent] as const] : []))
  );
  const isValid = (label: string) => {
    let depth = 0;
    for (let parent = parents.get(label); parent !== undefined; parent = parents.get(parent)) {
      depth += 1;
      if (depth > MAX_DEPTH) return false;
    }
    return depth > 0;
  };
  const valid = new Set([...parents.keys()].filter(isValid));
  const withChildren = new Set([...valid].map((label) => parents.get(label)));
  return options.map((opt) => {
    const { parent, groupName, ...rest } = opt;
    const keepsParent = valid.has(opt.label);
    const keepsName = withChildren.has(opt.label) && !!groupName?.trim() && groupName !== opt.label;
    if (("parent" in opt) === keepsParent && ("groupName" in opt) === keepsName) return opt;
    return { ...rest, ...(keepsParent && { parent }), ...(keepsName && { groupName }) };
  });
}

// 子の名前 → 親の名前
export function buildParentMap(options: SelectOption[]): Map<string, string> {
  return new Map(normalizeParents(options).flatMap((opt) => (opt.parent ? [[opt.label, opt.parent] as const] : [])));
}

// 親の名前 → 変更されたグループ名（変更されていなければ含まない）
export function buildGroupNameMap(options: SelectOption[]): Map<string, string> {
  return new Map(normalizeParents(options).flatMap((opt) => (opt.groupName ? [[opt.label, opt.groupName] as const] : [])));
}

// 今の並びを保ったまま、子を親のすぐ下に集める
export function arrangeByParent(options: SelectOption[]): SelectOption[] {
  const normalized = normalizeParents(options);
  const collect = (parent: string | undefined): SelectOption[] =>
    normalized.filter((opt) => opt.parent === parent).flatMap((opt) => [opt, ...collect(opt.label)]);
  return collect(undefined);
}

// 親を0とした深さ
export function depthOf(options: SelectOption[], label: string): number {
  const parent = options.find((opt) => opt.label === label)?.parent;
  return parent ? 1 + depthOf(options, parent) : 0;
}

// 自身と、その下にあるすべての選択肢の名前
export function subtreeOf(options: SelectOption[], label: string): string[] {
  return [label, ...options.filter((opt) => opt.parent === label).flatMap((opt) => subtreeOf(options, opt.label))];
}

// labelをparentの子にできるか。labelの下にある選択肢も含めて3段に収まる場合だけ。labelがnullなら、新しい選択肢
export function canBeParent(options: SelectOption[], label: string | null, parent: string): boolean {
  if (label === null) return depthOf(options, parent) < MAX_DEPTH;
  const subtree = subtreeOf(options, label);
  const height = Math.max(...subtree.map((l) => depthOf(options, l))) - depthOf(options, label);
  return !subtree.includes(parent) && depthOf(options, parent) + 1 + height <= MAX_DEPTH;
}

// フォームで選んだ親を、今の一覧でも使えるか。選んだあとの移動や削除で、使えなくなることがある
export function isUsableParent(options: SelectOption[], label: string | null, parent: string | null): boolean {
  return parent === null || (options.some((opt) => opt.label === parent) && canBeParent(options, label, parent));
}

const renumber = (options: SelectOption[]) => options.map((opt, i) => ({ ...opt, order: i }));

// 選択肢の親（nullで外す）などを変える。並びは変わらず、表示するときに親の下へ集まる
export function setGroup(
  options: SelectOption[],
  label: string,
  group: { parent: string | null; groupName?: string }
): SelectOption[] {
  const next = options.map((opt) =>
    opt.label === label ? { ...opt, parent: group.parent ?? undefined, groupName: group.groupName?.trim() } : opt
  );
  return renumber(arrangeByParent(sortByOrder(next)));
}

// 名前・色・親・グループ名を変更する。名前を変えたときは子の参照も合わせる
// 既にある名前にまとめる場合は、まとめる先の親とグループ名を残し、子はまとめる先へ移す
export function editPerformer(
  options: SelectOption[],
  from: string,
  to: string,
  color: string,
  group: { parent: string | null; groupName?: string }
): SelectOption[] {
  const isMerge = from !== to && options.some((opt) => opt.label === to);
  // まとめる先が自身の下にある場合は、自身のいた位置へ引き上げる
  const lifted = isMerge && subtreeOf(options, from).includes(to);
  const fromParent = options.find((opt) => opt.label === from)?.parent;
  const edited = editOption(options, from, to, color).map((opt) => {
    if (lifted && opt.label === to) return { ...opt, parent: fromParent };
    return opt.parent === from ? { ...opt, parent: to } : opt;
  });
  return isMerge ? renumber(arrangeByParent(sortByOrder(edited))) : setGroup(edited, to, group);
}

// ドラッグで離す位置。beforeとafterはその行の上端・下端、ontoは中央、endは一覧の一番下
export type DropPosition = "before" | "after" | "onto" | "end";

export type DropPlan = {
  parent: string | null; // 移動後の親
  index: number; // 移動前の並びで、どの行の前に入るか
};

// optionsは表示中の並び（arrangeByParent済み）。変化が無い場合や、置けない場合はnullを返す
export function planDrop(
  options: SelectOption[],
  label: string,
  target: string,
  position: DropPosition
): DropPlan | null {
  const from = options.findIndex((opt) => opt.label === label);
  const at = options.findIndex((opt) => opt.label === target);
  if (from === -1 || at === -1) return null;
  const parentOf = (l: string) => options.find((opt) => opt.label === l)?.parent ?? null;
  // 下にある選択肢はすぐ後ろに続くため、数だけで終わりの位置が決まる
  const endOf = (l: string) => options.findIndex((opt) => opt.label === l) + subtreeOf(options, l).length;
  const current = parentOf(label);

  let plan: DropPlan;
  if (position === "end") {
    plan = { parent: null, index: options.length };
  } else if (position === "onto") {
    if (current === target || !canBeParent(options, label, target)) return null;
    return { parent: target, index: endOf(target) };
  } else {
    // 子を持つ選択肢の下端は、最初の子の前にあたる
    const opensGroup = position === "after" && options.some((opt) => opt.parent === target);
    plan = { parent: opensGroup ? target : parentOf(target), index: position === "before" ? at : at + 1 };
    // 3段に収まらない場合は、収まる階層まで上がり、そのグループの後ろに置く
    while (plan.parent !== null && !canBeParent(options, label, plan.parent)) {
      plan = { parent: parentOf(plan.parent), index: endOf(plan.parent) };
    }
  }

  const stays = plan.index >= from && plan.index <= endOf(label);
  return stays && plan.parent === current ? null : plan;
}

export function applyDrop(options: SelectOption[], label: string, plan: DropPlan): SelectOption[] {
  const subtree = new Set(subtreeOf(options, label));
  const moved = options
    .filter((opt) => subtree.has(opt.label))
    .map((opt) => (opt.label === label ? { ...opt, parent: plan.parent ?? undefined } : opt));
  const rest = (part: SelectOption[]) => part.filter((opt) => !subtree.has(opt.label));
  return renumber(
    arrangeByParent([...rest(options.slice(0, plan.index)), ...moved, ...rest(options.slice(plan.index))])
  );
}

// キーボードや読み上げの操作で、同じ親の中を1つ動かす。動かせない場合はnullを返す
export function stepOption(options: SelectOption[], label: string, direction: -1 | 1): SelectOption[] | null {
  const parent = options.find((opt) => opt.label === label)?.parent;
  const siblings = options.filter((opt) => opt.parent === parent);
  const at = siblings.findIndex((opt) => opt.label === label);
  const next = siblings[at + direction];
  if (at === -1 || !next) return null;
  const start = options.indexOf(next);
  const index = direction === -1 ? start : start + subtreeOf(options, next.label).length;
  return applyDrop(options, label, { parent: parent ?? null, index });
}

// 名前ごとの集計を親子でまとめた木。childrenがあればグループになる
export type FamilyNode<T> = {
  title: string;
  own: T | null; // その名前自身の集計。子だけに予定がある場合はnull
  children: FamilyNode<T>[];
};

export function buildFamilies<T extends { title: string }>(groups: T[], parents: Map<string, string>): FamilyNode<T>[] {
  const nodes = new Map<string, FamilyNode<T>>();
  const roots: FamilyNode<T>[] = [];
  const nodeOf = (title: string): FamilyNode<T> => {
    const known = nodes.get(title);
    if (known) return known;
    const node: FamilyNode<T> = { title, own: null, children: [] };
    nodes.set(title, node);
    const parent = parents.get(title);
    (parent === undefined ? roots : nodeOf(parent).children).push(node);
    return node;
  };
  for (const group of groups) nodeOf(group.title).own = group;
  return roots;
}
