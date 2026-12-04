import { describe, expect, it } from "vite-plus/test";

import { shouldSettleLiveVoiceActivityStream } from "../../../src/pages/chat/voice-secretary/voiceActivityStreamModel";

describe("voice activity stream model", () => {
  it("settles the current live card before a new short hypothesis replaces it", () => {
    expect(
      shouldSettleLiveVoiceActivityStream(
        {
          id: "stream-1",
          phase: "interim",
          text: "可某一路到后 mosapiens 的这个这个这个快速通道所以语言它远远不是或者是以语言为代表整个符",
          mode: "document",
          updatedAt: 1000,
        },
        "最为",
        "interim",
      ),
    ).toBe(true);
  });
});
