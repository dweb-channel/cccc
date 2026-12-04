// @vitest-environment happy-dom

import { describe, expect, it } from "vite-plus/test";

import { getComposerPreviewPosition } from "./ComposerFilePreview.model";

describe("getComposerPreviewPosition", () => {
  it("keeps the floating image preview inside the viewport", () => {
    const position = getComposerPreviewPosition({
      anchor: { left: 90, right: 260, top: 460, bottom: 492, width: 170, height: 32 },
      viewport: { width: 360, height: 520 },
      preview: { width: 224, height: 230 },
      gap: 8,
      margin: 12,
    });

    expect(position.left).toBeGreaterThanOrEqual(12);
    expect(position.left + 224).toBeLessThanOrEqual(348);
    expect(position.top).toBeGreaterThanOrEqual(12);
    expect(position.top + 230).toBeLessThanOrEqual(508);
  });
});
