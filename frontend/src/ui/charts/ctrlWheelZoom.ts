import type * as echarts from "echarts";

export type ZoomRange = [number, number];

export interface ZoomState2D {
  x: ZoomRange;
  y: ZoomRange;
}

export interface GridRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MIN_SPAN = 1.5; // Up to ~66x zoom

/**
 * Compute normalized pointer anchor (relX, relY) inside the actual Cartesian plot grid
 * (excluding axis labels, margins, and colorbars).
 */
export function computeGridAnchor(
  mouseX: number,
  mouseY: number,
  grid: GridRect,
  invertY = false,
): { relX: number; relY: number } {
  const width = Math.max(1, grid.width);
  const height = Math.max(1, grid.height);
  const relX = Math.max(0, Math.min(1, (mouseX - grid.x) / width));
  const rawRelY = Math.max(0, Math.min(1, (mouseY - grid.y) / height));
  // Standard Cartesian Y axis has 0% at bottom and 100% at top; inverted Y (PAE) has 0% at top
  const relY = invertY ? rawRelY : 1 - rawRelY;
  return { relX, relY };
}

/**
 * Read ECharts' exact rendered Cartesian2D plot rectangle `{ x, y, width, height }`
 * relative to the chart container element.
 */
export function getChartGridRect(
  chart: echarts.ECharts,
  fallbackWidth: number,
  fallbackHeight: number,
): GridRect {
  const internal = chart as unknown as {
    getModel?: () => {
      getComponent?: (
        mainType: string,
        idx?: number,
      ) => { coordinateSystem?: { getRect?: () => GridRect } } | undefined;
    };
  };
  const rect = internal.getModel?.()?.getComponent?.("grid", 0)?.coordinateSystem?.getRect?.();
  if (rect && rect.width > 0 && rect.height > 0) {
    return rect;
  }

  const opt = chart.getOption() as {
    grid?: Array<{ left?: number; right?: number; top?: number; bottom?: number }>;
  };
  const g = opt?.grid?.[0];
  const left = typeof g?.left === "number" ? g.left : 0;
  const right = typeof g?.right === "number" ? g.right : 0;
  const top = typeof g?.top === "number" ? g.top : 0;
  const bottom = typeof g?.bottom === "number" ? g.bottom : 0;
  return {
    x: left,
    y: top,
    width: Math.max(1, fallbackWidth - left - right),
    height: Math.max(1, fallbackHeight - top - bottom),
  };
}

/**
 * Read live `[start, end]` percentages directly from the ECharts instance so zoom
 * always starts from the exact current state (including after a click-and-drag pan).
 */
function readLiveRanges(chart: echarts.ECharts, fallback: ZoomState2D): ZoomState2D {
  const opt = chart.getOption() as {
    dataZoom?: Array<{ id?: string; start?: number; end?: number }>;
  };
  const dzList = opt?.dataZoom ?? [];
  if (dzList.length === 0) return fallback;
  const zx = dzList.find((d) => d.id === "zoom-x") ?? dzList[0];
  const zy = dzList.find((d) => d.id === "zoom-y") ?? dzList[1];
  return {
    x:
      typeof zx?.start === "number" && typeof zx?.end === "number"
        ? [zx.start, zx.end]
        : fallback.x,
    y:
      typeof zy?.start === "number" && typeof zy?.end === "number"
        ? [zy.start, zy.end]
        : fallback.y,
  };
}

/**
 * Compute a new [start, end] percentage range after zooming by `scale` (< 1 zooms in, > 1 zooms out)
 * around a normalized anchor `anchor` in [0, 1] (0 = left/bottom edge, 1 = right/top edge).
 *
 * The data value at `anchor` remains pinned at the exact same pixel position!
 */
export function computeZoomRange(
  current: ZoomRange,
  scale: number,
  anchor = 0.5,
): ZoomRange {
  const [curStart, curEnd] = current;
  const span = Math.max(MIN_SPAN, curEnd - curStart);
  const clampedAnchor = Math.max(0, Math.min(1, anchor));
  const pivot = curStart + span * clampedAnchor;
  const nextSpan = Math.max(MIN_SPAN, Math.min(100, span * scale));

  if (nextSpan >= 99.9) {
    return [0, 100];
  }

  let nextStart = pivot - nextSpan * clampedAnchor;
  let nextEnd = nextStart + nextSpan;

  if (nextStart < 0) {
    nextStart = 0;
    nextEnd = nextSpan;
  } else if (nextEnd > 100) {
    nextEnd = 100;
    nextStart = 100 - nextSpan;
  }

  return [
    Math.round(nextStart * 10000) / 10000,
    Math.round(nextEnd * 10000) / 10000,
  ];
}

export function isRangeZoomed(range: ZoomRange): boolean {
  return range[0] > 0.25 || range[1] < 99.75;
}

export interface AttachCtrlWheelZoomOptions {
  el: HTMLElement;
  chart: echarts.ECharts;
  axes: "x" | "xy";
  /** True for inverted Y axes like PAE heatmap where 0% is at the top of the grid */
  invertY?: boolean;
  /** Read current persisted zoom ranges */
  getRanges: () => ZoomState2D;
  /** Persist & notify React state */
  setRanges: (next: ZoomState2D) => void;
}

/**
 * Attach a non-passive `wheel` listener that zooms the ECharts `dataZoom` axes ONLY when
 * `Ctrl` (or `Cmd` on macOS / trackpad pinch) is held, pinned accurately to the exact
 * mouse position inside the Cartesian plot grid. Normal mouse-wheel scrolling is never hijacked.
 */
export function attachCtrlWheelZoom({
  el,
  chart,
  axes,
  invertY = false,
  getRanges,
  setRanges,
}: AttachCtrlWheelZoomOptions): () => void {
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    if (e.deltaY === 0) return;

    // Prevent browser page zoom while cursor is over the chart
    e.preventDefault();

    const containerRect = el.getBoundingClientRect();
    const mouseX = e.clientX - containerRect.left;
    const mouseY = e.clientY - containerRect.top;
    const grid = getChartGridRect(chart, containerRect.width, containerRect.height);
    const { relX, relY } = computeGridAnchor(mouseX, mouseY, grid, invertY);

    // Wheel up (deltaY < 0) => zoom in (smaller span); wheel down (deltaY > 0) => zoom out
    const scale = e.deltaY < 0 ? 0.8 : 1.25;
    const cur = readLiveRanges(chart, getRanges());

    const nextX = computeZoomRange(cur.x, scale, relX);
    const nextY: ZoomRange =
      axes === "xy" ? computeZoomRange(cur.y, scale, relY) : cur.y;

    setRanges({ x: nextX, y: nextY });

    if (axes === "xy") {
      chart.dispatchAction({
        type: "dataZoom",
        batch: [
          { dataZoomIndex: 0, start: nextX[0], end: nextX[1] },
          { dataZoomIndex: 1, start: nextY[0], end: nextY[1] },
        ],
      });
    } else {
      chart.dispatchAction({
        type: "dataZoom",
        dataZoomIndex: 0,
        start: nextX[0],
        end: nextX[1],
      });
    }
  };

  el.addEventListener("wheel", onWheel, { passive: false });
  return () => el.removeEventListener("wheel", onWheel);
}

/**
 * Step-zoom programmatically (for + / - toolbar buttons) around the center of the current view.
 */
export function stepChartZoom(
  chart: echarts.ECharts | null,
  axes: "x" | "xy",
  scale: number,
  getRanges: () => ZoomState2D,
  setRanges: (next: ZoomState2D) => void,
): void {
  if (!chart) return;
  const cur = readLiveRanges(chart, getRanges());
  const nextX = computeZoomRange(cur.x, scale, 0.5);
  const nextY: ZoomRange =
    axes === "xy" ? computeZoomRange(cur.y, scale, 0.5) : cur.y;
  setRanges({ x: nextX, y: nextY });

  if (axes === "xy") {
    chart.dispatchAction({
      type: "dataZoom",
      batch: [
        { dataZoomIndex: 0, start: nextX[0], end: nextX[1] },
        { dataZoomIndex: 1, start: nextY[0], end: nextY[1] },
      ],
    });
  } else {
    chart.dispatchAction({
      type: "dataZoom",
      dataZoomIndex: 0,
      start: nextX[0],
      end: nextX[1],
    });
  }
}
