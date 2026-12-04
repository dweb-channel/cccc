import { describe, expect, it } from "vite-plus/test";
import { resolveVoiceComposerActivity } from "./voiceComposerActivity";

const idle = {
  recording: false,
  promptWaiting: false,
  promptReady: false,
  askSummary: "",
  transcriptSummary: "",
};

describe("voice composer activity", () => {
  it("orders prompt progress before ask replies and old transcript", () => {
    expect(
      resolveVoiceComposerActivity({ ...idle, promptWaiting: true, askSummary: "Reply ready" }),
    ).toBe("promptWaiting");
    expect(
      resolveVoiceComposerActivity({ ...idle, promptReady: true, transcriptSummary: "x" }),
    ).toBe("promptReady");
    expect(
      resolveVoiceComposerActivity({ ...idle, askSummary: "Reply ready", transcriptSummary: "x" }),
    ).toBe("ask");
    expect(resolveVoiceComposerActivity({ ...idle, transcriptSummary: "x" })).toBe("transcript");
    expect(resolveVoiceComposerActivity(idle)).toBe("");
  });
});
