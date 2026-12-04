import { describe, expect, it, vi } from "vite-plus/test";

import { refreshGlobalEventsFallback } from "./globalEventFallback";

describe("global event polling fallback", () => {
  it("does not refresh while the document is hidden", () => {
    const refreshGroups = vi.fn();

    refreshGlobalEventsFallback(true, refreshGroups);

    expect(refreshGroups).not.toHaveBeenCalled();
  });
});
