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

export interface ValueBounds2D {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

const MIN_SPAN = 1.5; // Up to ~66x zoom on category axes
const MIN_VALUE_RATIO = 0.01; // Up to 100x zoom on continuous value axes

/**
 * Compute exact data-space bounds after zooming by `scale` (< 1 zooms in, > 1 zooms out)
 * around exact data coordinate `(pivotX, pivotY)` underneath the mouse cursor.
 *
 * Guarantees mathematically that `(pivotX, pivotY)` remains at the EXACT same pixel
 * coordinate before and after zooming — including at bottom-left, top-right, or empty corners!
 */
export function computeValueZoomBounds(
  current: ValueBounds2D,
  base: ValueBounds2D,
  scale: number,
  pivotX: number,
  pivotY: number,
): ValueBounds2D | null {
  const curXSpan = current.xMax - current.xMin;
  const curYSpan = current.yMax - current.yMin;
  const baseXSpan = Math.max(1e-9, base.xMax - base.xMin);
  const baseYSpan = Math.max(1e-9, base.yMax - base.yMin);

  if (curXSpan <= 0 || curYSpan <= 0) return null;

  const minXSpan = baseXSpan * MIN_VALUE_RATIO;
  const minYSpan = baseYSpan * MIN_VALUE_RATIO;

  // Clamp scale so neither axis zooms deeper than 100x
  const clampedScaleX = Math.max(minXSpan / curXSpan, scale);
  const clampedScaleY = Math.max(minYSpan / curYSpan, scale);
  const effScale = scale < 1 ? Math.max(clampedScaleX, clampedScaleY) : scale;

  const nextXMin = pivotX - (pivotX - current.xMin) * effScale;
  const nextXMax = pivotX + (current.xMax - pivotX) * effScale;
  const nextYMin = pivotY - (pivotY - current.yMin) * effScale;
  const nextYMax = pivotY + (current.yMax - pivotY) * effScale;

  const nextXSpan = nextXMax - nextXMin;
  const nextYSpan = nextYMax - nextYMin;

  // When zooming out back to (or beyond) the initial full view, snap cleanly to auto-bounds
  if (effScale > 1 && nextXSpan >= baseXSpan * 0.985 && nextYSpan >= baseYSpan * 0.985) {
    return null;
  }

  return {
    xMin: nextXMin,
    xMax: nextXMax,
    yMin: nextYMin,
    yMax: nextYMax,
  };
}

/**
 * Shift data-space bounds 1:1 with a pointer drag delta `(dx, dy)` in pixels over `grid`.
 */
export function panValueBounds(
  current: ValueBounds2D,
  dxPx: number,
  dyPx: number,
  grid: GridRect,
): ValueBounds2D {
  const xSpan = current.xMax - current.xMin;
  const ySpan = current.yMax - current.yMin;
  const dxVal = -(dxPx / Math.max(1, grid.width)) * xSpan;
  const dyVal = (dyPx / Math.max(1, grid.height)) * ySpan;
  return {
    xMin: current.xMin + dxVal,
    xMax: current.xMax + dxVal,
    yMin: current.yMin + dyVal,
    yMax: current.yMax + dyVal,
  };
}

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
 * Read the exact currently displayed numeric axis bounds `[xMin, xMax, yMin, yMax]`
 * directly from ECharts' live Cartesian pixel-to-data mapping.
 */
export function readRenderedValueBounds(
  chart: echarts.ECharts,
  grid: GridRect,
): ValueBounds2D | null {
  try {
    const topLeft = chart.convertFromPixel({ gridIndex: 0 }, [grid.x, grid.y]);
    const bottomRight = chart.convertFromPixel({ gridIndex: 0 }, [
      grid.x + grid.width,
      grid.y + grid.height,
    ]);
    if (!Array.isArray(topLeft) || !Array.isArray(bottomRight)) return null;
    const xMin = Number(topLeft[0]);
    const xMax = Number(bottomRight[0]);
    const yMax = Number(topLeft[1]);
    const yMin = Number(bottomRight[1]);
    if (
      !Number.isFinite(xMin) ||
      !Number.isFinite(xMax) ||
      !Number.isFinite(yMin) ||
      !Number.isFinite(yMax) ||
      xMax <= xMin ||
      yMax <= yMin
    ) {
      return null;
    }
    return { xMin, xMax, yMin, yMax };
  } catch {
    return null;
  }
}

export interface AttachValueAxisZoomPanOptions {
  el: HTMLElement;
  chart: echarts.ECharts;
  getBounds: () => ValueBounds2D | null;
  getBaseBounds: () => ValueBounds2D | null;
  setBaseBounds: (base: ValueBounds2D | null) => void;
  applyBounds: (next: ValueBounds2D | null) => void;
  isPanDisabled: () => boolean;
}

/**
 * Pixel-exact cursor-pinned `Ctrl + wheel` zoom + 1:1 drag-pan for continuous 2D value charts
 * (such as `ScatterParetoChart`). Completely bypasses ECharts `dataZoom`'s `dataExtent`
 * clamping jump so zooming toward any corner (including bottom-left) stays 100% glued to
 * the mouse cursor.
 */
export function attachValueAxisZoomPan({
  el,
  chart,
  getBounds,
  getBaseBounds,
  setBaseBounds,
  applyBounds,
  isPanDisabled,
}: AttachValueAxisZoomPanOptions): () => void {
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    if (e.deltaY === 0) return;
    e.preventDefault();

    const containerRect = el.getBoundingClientRect();
    const grid = getChartGridRect(chart, containerRect.width, containerRect.height);
    const rendered = readRenderedValueBounds(chart, grid);
    if (!rendered) return;

    const current = getBounds() ?? rendered;
    let base = getBaseBounds();
    if (!base) {
      base = rendered;
      setBaseBounds(base);
    }

    // Clamp mouse pixel inside the grid rect so scrolling over margins/axes zooms cleanly at the edge
    const rawX = e.clientX - containerRect.left;
    const rawY = e.clientY - containerRect.top;
    const clampedX = Math.max(grid.x, Math.min(grid.x + grid.width, rawX));
    const clampedY = Math.max(grid.y, Math.min(grid.y + grid.height, rawY));

    const relX = (clampedX - grid.x) / Math.max(1, grid.width);
    const relY = 1 - (clampedY - grid.y) / Math.max(1, grid.height);
    const pivotX = current.xMin + relX * (current.xMax - current.xMin);
    const pivotY = current.yMin + relY * (current.yMax - current.yMin);

    const scale = e.deltaY < 0 ? 0.8 : 1.25;
    const next = computeValueZoomBounds(current, base, scale, pivotX, pivotY);
    if (next === null) {
      setBaseBounds(null);
    }
    applyBounds(next);
  };

  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let activeGrid: GridRect | null = null;

  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || isPanDisabled()) return;
    if (!getBounds()) return; // Only pan when zoomed in
    const containerRect = el.getBoundingClientRect();
    const grid = getChartGridRect(chart, containerRect.width, containerRect.height);
    const mx = e.clientX - containerRect.left;
    const my = e.clientY - containerRect.top;
    if (mx < grid.x || mx > grid.x + grid.width || my < grid.y || my > grid.y + grid.height) {
      return;
    }
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    activeGrid = grid;
  };

  const onMouseMove = (e: MouseEvent) => {
    if (!dragging || !activeGrid) return;
    const cur = getBounds();
    if (!cur) {
      dragging = false;
      return;
    }
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (dx === 0 && dy === 0) return;
    lastX = e.clientX;
    lastY = e.clientY;
    applyBounds(panValueBounds(cur, dx, dy, activeGrid));
  };

  const onMouseUp = () => {
    dragging = false;
    activeGrid = null;
  };

  el.addEventListener("wheel", onWheel, { passive: false });
  el.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);

  return () => {
    el.removeEventListener("wheel", onWheel);
    el.removeEventListener("mousedown", onMouseDown);
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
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
 * Attach a non-passive `wheel` listener that zooms ECharts `dataZoom` axes ONLY when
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
