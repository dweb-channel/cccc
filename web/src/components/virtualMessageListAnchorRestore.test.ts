import { describe, expect, it } from "vite-plus/test";

import {
  getInitialAnchorCorrection,
  getMessageAnchorOffset,
  getScrollOffsetForMessageAnchor,
} from "./virtualMessageListAnchorRestore";

describe("virtual message anchor offset", () => {
  it("round-trips an anchor partially scrolled above the viewport", () => {
    const offsetPx = getMessageAnchorOffset(640, 520);

    expect(offsetPx).toBe(120);
    expect(getScrollOffsetForMessageAnchor(520, offsetPx)).toBe(640);
  });
});

describe("initial virtual message anchor correction", () => {
  it("corrects delayed measurements until expiry and ignores sub-pixel changes", () => {
    const measurements = [
      [260, 500, true, 1380],
      [80.4, 500, true, 1200],
      [260, 2001, false, 1200],
    ] as const;
    const fixed = { currentScrollTop: 1200, lockedAnchorTop: 80, expiresAt: 2000 };
    expect(
      measurements.map(([currentAnchorTop, now]) => [
        currentAnchorTop,
        now,
        getInitialAnchorCorrection({ ...fixed, currentAnchorTop, now }),
      ]),
    ).toEqual(
      measurements.map(([top, now, active, scrollTop]) => [top, now, { active, scrollTop }]),
    );
  });
});
