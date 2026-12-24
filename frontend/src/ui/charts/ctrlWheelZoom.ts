import type * as echarts from "echarts";

export type ZoomRange = [number, number];

export interface ZoomState2D {
  x: ZoomRange;
  y: ZoomRange;
}

const MIN_SPAN = 2; // Minimum 2% window (up to 50x zoom)

/**
 * Compute a new [start, end] percentage range after zooming by `scale` (< 1 zooms in, > 1 zooms out)
 * around a normalized anchor `anchor` in [0, 1] (0 = left/bottom edge, 1 = right/top edge).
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
    Math.round(nextStart * 100) / 100,
    Math.round(nextEnd * 100) / 100,
  ];
}

export function isRangeZoomed(range: ZoomRange): boolean {
  return range[0] > 0.5 || range[1] < 99.5;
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
 * `Ctrl` (or `Cmd` on macOS / trackpad pinch) is held. Normal mouse-wheel scrolling is
 * never hijacked, so page scrolling remains 100% smooth everywhere.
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

    const rect = el.getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const relX = Math.max(0, Math.min(1, (e.clientX - rect.left) / width));
    const rawRelY = Math.max(0, Math.min(1, (e.clientY - rect.top) / height));
    // Standard Cartesian Y axis has 0% at bottom and 100% at top; inverted Y (PAE) has 0% at top
    const relY = invertY ? rawRelY : 1 - rawRelY;

    // Wheel up (deltaY < 0) => zoom in (smaller span); wheel down (deltaY > 0) => zoom out
    const scale = e.deltaY < 0 ? 0.8 : 1.25;
    const cur = getRanges();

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
  const cur = getRanges();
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
