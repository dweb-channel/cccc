import { describe, expect, it } from "vite-plus/test";

import {
  shouldRearmTopHistoryLoad,
  shouldTriggerTopHistoryLoad,
} from "../../src/components/virtualMessageListPrependCompensation";

describe("virtualMessageListPrependCompensation", () => {
  it("does not trigger another history load while prepend compensation is active", () => {
    expect(
      shouldTriggerTopHistoryLoad({
        scrollTop: 12,
        topTriggerPx: 80,
        topLoadArmed: true,
        hasMoreHistory: true,
        isLoadingHistory: false,
        isPrependCompensating: true,
        hasLoadMoreHandler: true,
      }),
    ).toBe(false);
  });

  it("does not rearm top history loading during prepend compensation", () => {
    expect(
      shouldRearmTopHistoryLoad({ scrollTop: 320, topRearmPx: 240, isPrependCompensating: true }),
    ).toBe(false);
    expect(
      shouldRearmTopHistoryLoad({ scrollTop: 320, topRearmPx: 240, isPrependCompensating: false }),
    ).toBe(true);
  });
});
