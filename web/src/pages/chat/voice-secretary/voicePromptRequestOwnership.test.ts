import { describe, expect, it } from "vite-plus/test";

import { voicePromptRequestOwnership } from "./voiceComposerUtils";

describe("voicePromptRequestOwnership", () => {
  const finishedRequest = {
    requestId: "request-a",
    pendingGroupId: "group-a",
    targetGroupId: "group-b",
    task: {
      target: { request_id: "request-a", group_id: "group-a" },
      phase: "failed",
      cleanup_confirmed: true,
    },
  };

  it("allows an explicit new request after the owning task failed or was cancelled and cleaned up", () => {
    expect(voicePromptRequestOwnership(finishedRequest)).toBe("none");
    expect(
      voicePromptRequestOwnership({
        ...finishedRequest,
        task: { ...finishedRequest.task, phase: "cancelled" },
      }),
    ).toBe("none");
  });
});
