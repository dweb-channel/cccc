import { describe, expect, it } from "vite-plus/test";

import { getTerminalSignalRefreshDelayMs } from "../../src/hooks/useActorDisplayState";

describe("useActorDisplayState terminal signal refresh scheduling", () => {
  it("schedules one refresh just after an idle prompt signal expires", () => {
    expect(getTerminalSignalRefreshDelayMs({ kind: "idle_prompt", updatedAt: 1000 }, 1000)).toBe(
      3050,
    );
    expect(getTerminalSignalRefreshDelayMs({ kind: "idle_prompt", updatedAt: 1000 }, 4050)).toBe(0);
  });
});
