import { describe, expect, it } from "vitest";
import { computeGridAnchor, computeZoomRange, isRangeZoomed } from "./ctrlWheelZoom";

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

  it("computes grid-relative anchor ignoring axis margins and colorbar", () => {
    // Container 600x400 with grid left=58, right=72 (width=470), top=20, bottom=42 (height=338)
    const grid = { x: 58, y: 20, width: 470, height: 338 };

    // Mouse at exact left/bottom corner of the plot
    expect(computeGridAnchor(58, 358, grid, false)).toEqual({ relX: 0, relY: 0 });
    // Mouse at exact right/top corner of the plot
    expect(computeGridAnchor(528, 20, grid, false)).toEqual({ relX: 1, relY: 1 });
    // Inverted Y axis (PAE heatmap): top of plot is 0, bottom is 1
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
