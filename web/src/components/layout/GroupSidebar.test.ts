import { describe, expect, it } from "vite-plus/test";

import { getSidebarReorderActivation } from "./groupSidebarModel";

describe("getSidebarReorderActivation", () => {
  it("disables reordering when collapsed or read-only", () => {
    expect(getSidebarReorderActivation({ isCollapsed: true, readOnly: false })).toBe("disabled");
    expect(getSidebarReorderActivation({ isCollapsed: false, readOnly: true })).toBe("disabled");
  });

  // The collapsed rail and the expanded list get different padding; the safe-area inset is what
  // keeps the last row above the home indicator in both.
});
