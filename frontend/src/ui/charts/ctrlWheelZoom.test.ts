import { describe, expect, it } from "vitest";
import { computeZoomRange, isRangeZoomed } from "./ctrlWheelZoom";

describe("ctrlWheelZoom math", () => {
  it("zooms in around the center anchor", () => {
    const [s, e] = computeZoomRange([0, 100], 0.8, 0.5);
    expect(s).toBeCloseTo(10, 2);
    expect(e).toBeCloseTo(90, 2);
    expect(isRangeZoomed([s, e])).toBe(true);
  });

  it("zooms in around an off-center cursor anchor without drifting past bounds", () => {
    const [s, e] = computeZoomRange([0, 100], 0.5, 0.8);
    // Pivot = 80, span = 50 -> [40, 90]
    expect(s).toBeCloseTo(40, 2);
    expect(e).toBeCloseTo(90, 2);

    const [sEdge, eEdge] = computeZoomRange([0, 100], 0.5, 0.0);
    expect(sEdge).toBe(0);
    expect(eEdge).toBe(50);
  });

  it("zooms back out cleanly to [0, 100] and respects minimum span", () => {
    const out = computeZoomRange([10, 90], 1.5, 0.5);
    expect(out).toEqual([0, 100]);
    expect(isRangeZoomed(out)).toBe(false);

    const deep = computeZoomRange([49, 51], 0.1, 0.5);
    expect(deep[1] - deep[0]).toBeGreaterThanOrEqual(2);
  });
});
