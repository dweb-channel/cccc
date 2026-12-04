import { describe, expect, it } from "vite-plus/test";
import { shouldRefreshCapabilitiesAfterGlobalEvent } from "../../src/hooks/useGlobalEvents";

describe("useGlobalEvents open refresh policy", () => {
  it("ignores capability changes for other groups", () => {
    expect(
      shouldRefreshCapabilitiesAfterGlobalEvent(
        { kind: "capability.changed", data: { group_id: "g-other", capability_id: "skill:demo" } },
        "g-demo",
      ),
    ).toBe(false);
  });
});
