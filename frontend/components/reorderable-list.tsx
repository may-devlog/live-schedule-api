// つまみ（≡）をドラッグして並び替える一覧。ReorderScrollViewの中にReorderListを置いて使う
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type ScrollViewProps,
  type ViewProps,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

const EDGE_SIZE = 48; // 一覧の端からこの範囲に入ると、自動でスクロールする
export const TREE_INDENT = 24; // 子の行の字下げ
const MAX_SCROLL_SPEED = 0.8; // 自動スクロールの最高速度（px/ミリ秒）
const MIN_SCROLL_DISTANCE = 6; // 端の項目をつまんだだけでスクロールしないための、最小の移動量

type Scroller = {
  getOffset: () => number;
  getHeight: () => number;
  scrollBy: (delta: number) => void;
  measureTop: (callback: (top: number) => void) => void;
  setDragging: (dragging: boolean) => void;
};

const ScrollerContext = createContext<Scroller | null>(null);

export function ReorderScrollView({ children, ...props }: ScrollViewProps) {
  const scrollRef = useRef<ScrollView>(null);
  const metrics = useRef({ offset: 0, height: 0, contentHeight: 0, dragging: false });
  const [dragging, setDragging] = useState(false);

  const scroller = useMemo<Scroller>(
    () => ({
      getOffset: () => metrics.current.offset,
      getHeight: () => metrics.current.height,
      scrollBy: (delta) => {
        const { offset, height, contentHeight } = metrics.current;
        const next = Math.max(0, Math.min(offset + delta, contentHeight - height));
        if (next === offset) return;
        metrics.current.offset = next;
        scrollRef.current?.scrollTo({ y: next, animated: false });
      },
      // ScrollViewの型には無いが、ネイティブ・Webとも実体はViewと同じく位置を測れる
      measureTop: (callback) =>
        (scrollRef.current as unknown as View | null)?.measureInWindow((_x, y) => callback(y)),
      setDragging: (value) => {
        metrics.current.dragging = value;
        setDragging(value);
      },
    }),
    []
  );

  return (
    <ScrollerContext.Provider value={scroller}>
      <ScrollView
        {...props}
        ref={scrollRef}
        scrollEnabled={!dragging}
        scrollEventThrottle={16}
        onLayout={(e) => {
          metrics.current.height = e.nativeEvent.layout.height;
        }}
        onContentSizeChange={(_width, height) => {
          metrics.current.contentHeight = height;
        }}
        onScroll={(e) => {
          // ドラッグ中は自動スクロールの位置を正とする（遅れて届く古い位置で戻さない）
          if (!metrics.current.dragging) metrics.current.offset = e.nativeEvent.contentOffset.y;
        }}
      >
        {children}
      </ScrollView>
    </ScrollerContext.Provider>
  );
}

export type DropTarget = { key: string; position: "before" | "after" | "onto" | "end" };

// 親子のある一覧の並び替え。行の間に離すと移動、行の中央に重ねると、その行の子にする
// ドラッグ中はほかの行を動かさず、入る位置を線で示す
export type TreeReorder = {
  blockSize: (key: string) => number; // 一緒に動かす行の数（自身と、すぐ下に続く子や孫）
  // 離したときの結果。置けない場合や、変化が無い場合はnull
  plan: (key: string, target: DropTarget) => { index: number; depth: number; hint?: string } | null;
  onDrop: (key: string, target: DropTarget) => void;
  onStep: (key: string, direction: -1 | 1) => void;
};

type ReorderListProps<T> = {
  items: T[];
  keyOf: (item: T) => string;
  disabled?: boolean;
  onMove?: (key: string, targetKey: string) => void; // keyの項目を、targetKeyの項目がある位置へ移す
  tree?: TreeReorder; // 渡すと、onMoveの代わりにこちらを使う
  renderItem: (item: T, handle: React.ReactNode) => React.ReactNode;
};

type DragSession = {
  keys: string[];
  from: number;
  to: number;
  blockSize: number;
  drop: DropTarget | null; // treeのとき、今離すと入る位置
  rows: { y: number; height: number }[];
  startOffset: number;
  viewportTop: number | null; // 開始時の、スクロール枠の上端から見た項目の位置
  dy: number;
  frame: number;
  lastTime: number | null;
};

type DragState = {
  from: number;
  to: number;
  blockSize: number;
  translate: number;
  height: number;
  line: { y: number; depth: number } | null; // treeのとき、入る位置を示す線
  onto: string | null; // treeのとき、親にしようとしている行
  hint?: string;
};

const GROUP_ZONE = 0.3; // 行の上下からこの割合を除いた中央に重ねると、子にする
const END_ZONE = 4; // 一覧の一番下まで動かしたとみなす範囲

// ドラッグ中の行の中心が、どの行のどこに重なっているか
function findDrop(s: DragSession, center: number, tree: TreeReorder) {
  const last = s.rows.length - 1;
  const at = (i: number, position: DropTarget["position"]) => {
    const drop: DropTarget = { key: s.keys[i], position };
    const plan = tree.plan(s.keys[s.from], drop);
    return plan && { drop, plan };
  };
  if (center >= s.rows[last].y + s.rows[last].height - END_ZONE) return at(last, "end");
  const i = Math.max(0, s.rows.findIndex((row) => center < row.y + row.height));
  if (i >= s.from && i < s.from + s.blockSize) return null;
  const ratio = (center - s.rows[i].y) / s.rows[i].height;
  const onto = ratio > GROUP_ZONE && ratio < 1 - GROUP_ZONE ? at(i, "onto") : null;
  return onto ?? at(i, ratio < 0.5 ? "before" : "after");
}

export function ReorderList<T>({ items, keyOf, disabled = false, onMove, tree, renderItem }: ReorderListProps<T>) {
  const scroller = useContext(ScrollerContext);
  const heights = useRef(new Map<string, number>());
  const rowRefs = useRef(new Map<string, View>());
  const session = useRef<DragSession | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const keys = items.map(keyOf);
  const latest = useRef({ keys, onMove, tree, disabled });
  useEffect(() => {
    latest.current = { keys, onMove, tree, disabled };
  });

  const update = useCallback(() => {
    const s = session.current;
    if (!s || !scroller) return 0;
    const row = s.rows[s.from];
    const last = s.rows[s.rows.length - 1];
    const scrolled = scroller.getOffset() - s.startOffset;
    // 指が一覧の外に出ても、見えている範囲に留める（見えない位置に落とさない）
    const dy =
      s.viewportTop === null
        ? s.dy
        : Math.max(
            -row.height / 2 - s.viewportTop,
            Math.min(s.dy, scroller.getHeight() - row.height / 2 - s.viewportTop)
          );
    const tree = latest.current.tree;
    if (tree) {
      const total = last.y + last.height;
      // 一番上の行の前や、一番下の行の後ろにも置けるよう、中心が端に届くまで動かせるようにする
      const treeTop = Math.max(-row.height / 2, Math.min(row.y + dy + scrolled, total - row.height / 2));
      const found = findDrop(s, treeTop + row.height / 2, tree);
      s.drop = found?.drop ?? null;
      const onto = found?.drop.position === "onto" ? found.drop.key : null;
      const line = found && !onto
        ? { y: s.rows[found.plan.index]?.y ?? total, depth: found.plan.depth }
        : null;
      const translate = treeTop - row.y;
      const next: DragState = {
        from: s.from, to: s.from, blockSize: s.blockSize, translate, height: row.height, line, onto, hint: found?.plan.hint,
      };
      setDrag((prev) =>
        prev &&
        prev.translate === translate &&
        prev.onto === onto &&
        prev.hint === next.hint &&
        prev.line?.y === line?.y &&
        prev.line?.depth === line?.depth
          ? prev
          : next
      );
      return translate - scrolled;
    }
    // 一覧（ステータスは枠）の外には出さない
    const top = Math.max(
      s.rows[0].y,
      Math.min(row.y + dy + scrolled, last.y + last.height - row.height)
    );
    const bottom = top + row.height;
    const middle = (i: number) => s.rows[i].y + s.rows[i].height / 2;
    let to = s.from;
    while (to < s.rows.length - 1 && bottom > middle(to + 1)) to += 1;
    while (to > 0 && to <= s.from && top < middle(to - 1)) to -= 1;
    s.to = to;
    const translate = top - row.y;
    setDrag((prev) =>
      prev && prev.from === s.from && prev.to === to && prev.translate === translate
        ? prev
        : { from: s.from, to, blockSize: 1, translate, height: row.height, line: null, onto: null }
    );
    return translate - scrolled; // 画面上での移動量
  }, [scroller]);

  const finish = useCallback(
    (commit: boolean) => {
      const s = session.current;
      if (!s) return;
      session.current = null;
      cancelAnimationFrame(s.frame);
      scroller?.setDragging(false);
      setDrag(null);
      const current = latest.current;
      // ドラッグ中に一覧や行の高さ（画面の幅が変わったときなど）が変わっていたら、位置がずれるため並び替えない
      const unchanged =
        current.keys.length === s.keys.length &&
        current.keys.every(
          (key, i) => key === s.keys[i] && Math.abs((heights.current.get(key) ?? 0) - s.rows[i].height) < 1
        );
      if (!commit || !unchanged || current.disabled) return;
      if (current.tree) {
        if (s.drop) current.tree.onDrop(s.keys[s.from], s.drop);
      } else if (s.to !== s.from) {
        current.onMove?.(s.keys[s.from], s.keys[s.to]);
      }
    },
    [scroller]
  );

  useEffect(() => () => finish(false), [finish]);

  const start = useCallback(
    (key: string) => {
      const current = latest.current;
      const from = current.keys.indexOf(key);
      if (!scroller || session.current || current.disabled || from === -1) return;
      // Webでは、並び替えで位置だけが変わってもonLayoutが呼ばれない。
      // 項目は隙間なく縦に並ぶため、位置は覚えておかず、今の並び順と高さから求める
      const rows: DragSession["rows"] = [];
      let y = 0;
      for (const k of current.keys) {
        const height = heights.current.get(k);
        if (height === undefined) return;
        rows.push({ y, height });
        y += height;
      }
      const s: DragSession = {
        keys: current.keys,
        from,
        to: from,
        blockSize: current.tree?.blockSize(key) ?? 1,
        drop: null,
        rows,
        startOffset: scroller.getOffset(),
        viewportTop: null,
        dy: 0,
        frame: 0,
        lastTime: null,
      };
      session.current = s;
      scroller.setDragging(true);
      scroller.measureTop((frameTop) => {
        rowRefs.current.get(key)?.measureInWindow((_x, rowTop) => {
          s.viewportTop = rowTop - frameTop;
        });
      });

      const tick = (time: number) => {
        if (session.current !== s) return;
        const elapsed = Math.min(time - (s.lastTime ?? time), 50);
        s.lastTime = time;
        const moved = update();
        if (s.viewportTop !== null && Math.abs(s.dy) >= MIN_SCROLL_DISTANCE) {
          const height = scroller.getHeight();
          const edge = Math.min(EDGE_SIZE, height / 3);
          const center = s.viewportTop + moved + rows[from].height / 2;
          // 端に近いほど速くする。動かした向きにだけスクロールする
          const speed =
            s.dy < 0 && center < edge
              ? -Math.min(1, (edge - center) / edge)
              : s.dy > 0 && center > height - edge
                ? Math.min(1, (center - height + edge) / edge)
                : 0;
          if (speed !== 0) scroller.scrollBy(speed * MAX_SCROLL_SPEED * elapsed);
        }
        s.frame = requestAnimationFrame(tick);
      };
      s.frame = requestAnimationFrame(tick);
      update();
    },
    [scroller, update]
  );

  const move = useCallback((dy: number) => {
    if (session.current) session.current.dy = dy; // 表示は次のフレームで更新する
  }, []);

  const drop = useCallback(
    (commit: boolean) => {
      update();
      finish(commit);
    },
    [update, finish]
  );

  // 読み上げやキーボードの操作で1つずつ動かす
  const step = useCallback((key: string, direction: -1 | 1) => {
    const current = latest.current;
    if (session.current || current.disabled) return;
    if (current.tree) {
      current.tree.onStep(key, direction);
      return;
    }
    const target = current.keys[current.keys.indexOf(key) + direction];
    if (target !== undefined) current.onMove?.(key, target);
  }, []);

  // ドラッグ中は位置だけが変わるため、項目の中身は描き直さない
  const contents = useMemo(
    () =>
      items.map((item) => {
        const key = keyOf(item);
        return renderItem(
          item,
          <DragHandle id={key} disabled={disabled} onStart={start} onDrag={move} onEnd={drop} onStep={step} />
        );
      }),
    [items, keyOf, renderItem, disabled, start, move, drop, step]
  );

  return (
    <View>
      {keys.map((key, i) => {
        let translateY = 0;
        const isDragged = !!drag && i >= drag.from && i < drag.from + drag.blockSize;
        if (drag) {
          if (isDragged) translateY = drag.translate;
          else if (i > drag.from && i <= drag.to) translateY = -drag.height;
          else if (i < drag.from && i >= drag.to) translateY = drag.height;
        }
        return (
          <View
            key={key}
            ref={(node) => {
              if (node) rowRefs.current.set(key, node);
              else rowRefs.current.delete(key);
            }}
            collapsable={false}
            onLayout={(e: LayoutChangeEvent) => {
              heights.current.set(key, e.nativeEvent.layout.height);
            }}
            style={[{ transform: [{ translateY }] }, isDragged && styles.dragged, isDragged && !!tree && styles.draggedInTree, drag?.onto === key && styles.dropOnto]}
          >
            {contents[i]}
            {drag?.from === i && !!drag.hint && (
              <View style={styles.hint} pointerEvents="none">
                <Text style={styles.hintText} numberOfLines={1}>{drag.hint}</Text>
              </View>
            )}
          </View>
        );
      })}
      {drag?.line && (
        <View
          pointerEvents="none"
          style={[styles.dropLine, { top: Math.max(0, drag.line.y - 5), left: drag.line.depth * TREE_INDENT }]}
        />
      )}
    </View>
  );
}

type DragHandleProps = {
  id: string;
  disabled: boolean;
  onStart: (key: string) => void;
  onDrag: (dy: number) => void;
  onEnd: (commit: boolean) => void;
  onStep: (key: string, direction: -1 | 1) => void;
};

function DragHandle({ id, disabled, onStart, onDrag, onEnd, onStep }: DragHandleProps) {
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !disabled,
        onPanResponderGrant: () => onStart(id),
        onPanResponderMove: (_e, gesture) => onDrag(gesture.dy),
        onPanResponderRelease: (_e, gesture) => {
          onDrag(gesture.dy);
          ignoreNextClick();
          onEnd(true);
        },
        onPanResponderTerminate: () => onEnd(false),
        // スクロールなどに操作を渡さない
        onPanResponderTerminationRequest: () => false,
        onShouldBlockNativeResponder: () => true,
      }),
    // ドラッグ中に作り直すと移動量が途切れるため、ここに渡す関数は変わらないものにする
    [id, disabled, onStart, onDrag, onEnd]
  );

  return (
    <View
      {...responder.panHandlers}
      {...(Platform.OS === "web" && webHandleProps((direction) => onStep(id, direction)))}
      accessible
      accessibilityRole="button"
      accessibilityLabel={`「${id}」を並び替え`}
      accessibilityState={{ disabled }}
      accessibilityActions={[
        { name: "moveUp", label: "上へ移動" },
        { name: "moveDown", label: "下へ移動" },
      ]}
      onAccessibilityAction={(e) => onStep(id, e.nativeEvent.actionName === "moveUp" ? -1 : 1)}
      hitSlop={{ top: 6, bottom: 6, left: 6 }}
      style={[styles.handle, Platform.OS === "web" && webHandleStyle, disabled && styles.handleDisabled]}
    >
      <Ionicons name="reorder-three-outline" size={22} color="#787774" />
    </View>
  );
}

// Webでは、つまみを押したまま一覧の外で離すと背景のクリックになり、一覧が閉じてしまうため無視する
function ignoreNextClick() {
  if (Platform.OS !== "web") return;
  const ignore = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener("click", ignore, true);
  setTimeout(() => window.removeEventListener("click", ignore, true), 0);
}

// Webだけで使うキーボード操作（↑↓キー）
function webHandleProps(onStep: (direction: -1 | 1) => void) {
  return {
    tabIndex: 0,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      e.preventDefault();
      onStep(e.key === "ArrowUp" ? -1 : 1);
    },
  } as ViewProps;
}

// Webで、つまみに触れたときに画面のスクロールや文字の選択が始まらないようにする
const webHandleStyle = { touchAction: "none", userSelect: "none", cursor: "grab" } as unknown as ViewProps["style"];

const styles = StyleSheet.create({
  dragged: {
    zIndex: 1,
    elevation: 4,
    backgroundColor: "#ffffff",
    borderRadius: 3,
    shadowColor: "#000000",
    shadowOpacity: 0.18,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
  },
  draggedInTree: { opacity: 0.85 }, // 重ねた行が見えるよう、少し透かす
  dropOnto: { backgroundColor: "#DBEAFE", borderRadius: 3 },
  dropLine: { position: "absolute", right: 0, height: 2, borderRadius: 1, backgroundColor: "#3B82F6", zIndex: 2, elevation: 5 },
  hint: { position: "absolute", right: 4, top: 0, bottom: 8, maxWidth: "65%", justifyContent: "center" },
  hintText: {
    overflow: "hidden",
    borderRadius: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: "#2563EB",
    color: "#ffffff",
    fontSize: 12,
    fontWeight: "600",
  },
  handle: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 2,
  },
  handleDisabled: {
    opacity: 0.3,
  },
});
