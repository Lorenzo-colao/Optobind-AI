import { describe, expect, it } from "vitest";
import {
  computeGridAnchor,
  computeValueZoomBounds,
  computeZoomRange,
  isRangeZoomed,
  panValueBounds,
} from "./ctrlWheelZoom";

describe("ctrlWheelZoom math", () => {
  it("zooms in around the center anchor", () => {
    const [s, e] = computeZoomRange([0, 100], 0.8, 0.5);
    expect(s).toBeCloseTo(10, 4);
    expect(e).toBeCloseTo(90, 4);
    expect(isRangeZoomed([s, e])).toBe(true);
  });

  it("pins the exact coordinate under an arbitrary cursor anchor across repeated zoom ticks", () => {
    const anchor = 0.87;
    let range: [number, number] = [0, 100];
    const targetDataPct = range[0] + (range[1] - range[0]) * anchor; // 87.0

    for (let i = 0; i < 6; i++) {
      range = computeZoomRange(range, 0.8, anchor);
      const afterPct = range[0] + (range[1] - range[0]) * anchor;
      expect(afterPct).toBeCloseTo(targetDataPct, 3);
    }
  });

  it("pins exact data values at bottom-left corner without jumping to dataExtent", () => {
    const base = { xMin: 50, xMax: 100, yMin: 0, yMax: 4 };
    let bounds = base;
    // Cursor at bottom-left: relX = 0.12 -> pLDDT = 56, relY = 0.08 -> mRMSD = 0.32
    const relX = 0.12;
    const relY = 0.08;
    const pivotX = base.xMin + relX * (base.xMax - base.xMin);
    const pivotY = base.yMin + relY * (base.yMax - base.yMin);

    for (let i = 0; i < 8; i++) {
      const next = computeValueZoomBounds(bounds, base, 0.8, pivotX, pivotY);
      expect(next).not.toBeNull();
      bounds = next!;
      // Verify exact invariance: pivot stays at the EXACT same normalized pixel position!
      const afterRelX = (pivotX - bounds.xMin) / (bounds.xMax - bounds.xMin);
      const afterRelY = (pivotY - bounds.yMin) / (bounds.yMax - bounds.yMin);
      expect(afterRelX).toBeCloseTo(relX, 6);
      expect(afterRelY).toBeCloseTo(relY, 6);
    }

    // Zooming all the way back out snaps cleanly to null (auto-bounds)
    let cur = bounds;
    let resetHit = false;
    for (let i = 0; i < 12; i++) {
      const next = computeValueZoomBounds(cur, base, 1.25, pivotX, pivotY);
      if (next === null) {
        resetHit = true;
        break;
      }
      cur = next;
    }
    expect(resetHit).toBe(true);
  });

  it("pans data-space bounds 1:1 with pointer movement", () => {
    const grid = { x: 58, y: 20, width: 500, height: 400 };
    const start = { xMin: 60, xMax: 80, yMin: 0, yMax: 2 };
    // Drag right +50px (10% of width) => x shifts left by -2; drag down +40px (10% of height) => y shifts up by +0.2
    const next = panValueBounds(start, 50, 40, grid);
    expect(next.xMin).toBeCloseTo(58, 6);
    expect(next.xMax).toBeCloseTo(78, 6);
    expect(next.yMin).toBeCloseTo(0.2, 6);
    expect(next.yMax).toBeCloseTo(2.2, 6);
  });

  it("computes grid-relative anchor ignoring axis margins and colorbar", () => {
    const grid = { x: 58, y: 20, width: 470, height: 338 };
    expect(computeGridAnchor(58, 358, grid, false)).toEqual({ relX: 0, relY: 0 });
    expect(computeGridAnchor(528, 20, grid, false)).toEqual({ relX: 1, relY: 1 });
    expect(computeGridAnchor(58, 20, grid, true)).toEqual({ relX: 0, relY: 0 });
    expect(computeGridAnchor(528, 358, grid, true)).toEqual({ relX: 1, relY: 1 });
  });

  it("zooms back out cleanly to [0, 100] and respects minimum span", () => {
    const out = computeZoomRange([10, 90], 1.5, 0.5);
    expect(out).toEqual([0, 100]);
    expect(isRangeZoomed(out)).toBe(false);

    const deep = computeZoomRange([49, 51], 0.1, 0.5);
    expect(deep[1] - deep[0]).toBeGreaterThanOrEqual(1.5);
  });
});
