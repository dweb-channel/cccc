import { describe, expect, it } from "vite-plus/test";
import {
  beginVoiceAssistantRefresh,
  resetVoiceAssistantVisibleLoading,
  shouldApplyVoiceAssistantRefresh,
  shouldFinishVoiceAssistantVisibleLoading,
  type VoiceAssistantLoadingOwnership,
} from "./voiceAssistantLoadingOwnership";

function initialOwnership(): VoiceAssistantLoadingOwnership {
  return { dataSeq: 0, visibleLoadingSeq: 0 };
}

describe("voice assistant loading ownership", () => {
  it("keeps data and visible-loading ownership separate in either completion order", () => {
    const orders = [
      ["quiet", "visible"],
      ["visible", "quiet"],
    ] as const;
    for (const order of orders) {
      const visible = beginVoiceAssistantRefresh(initialOwnership(), { quiet: false });
      const quiet = beginVoiceAssistantRefresh(visible.next, { quiet: true });
      const requests = { visible: visible.request, quiet: quiet.request };
      for (const kind of order) {
        const request = requests[kind];
        const step = `${order.join(" then ")}: ${kind}`;
        expect(shouldApplyVoiceAssistantRefresh(quiet.next, request, true), step).toBe(
          kind === "quiet",
        );
        expect(shouldFinishVoiceAssistantVisibleLoading(quiet.next, request, true), step).toBe(
          kind === "visible",
        );
      }
    }
  });

  it("clears visible loading for ok:false or thrown visible refreshes", () => {
    const visible = beginVoiceAssistantRefresh(initialOwnership(), { quiet: false });

    expect(shouldFinishVoiceAssistantVisibleLoading(visible.next, visible.request, true)).toBe(
      true,
    );
  });

  it("clears loading on group switch and prevents old requests from owning new group UI", () => {
    const visible = beginVoiceAssistantRefresh(initialOwnership(), { quiet: false });
    const afterSwitch = resetVoiceAssistantVisibleLoading(visible.next);

    expect(afterSwitch.visibleLoadingSeq).toBe(0);
    expect(shouldApplyVoiceAssistantRefresh(afterSwitch, visible.request, false)).toBe(false);
    expect(shouldFinishVoiceAssistantVisibleLoading(afterSwitch, visible.request, false)).toBe(
      false,
    );
    expect(shouldFinishVoiceAssistantVisibleLoading(afterSwitch, visible.request, true)).toBe(
      false,
    );
  });
});
