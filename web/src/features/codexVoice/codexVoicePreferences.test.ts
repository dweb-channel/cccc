import { describe, expect, it } from "vitest";
import {
  normalizeCodexRealtimeVoice,
  normalizeCodexVoicePreferences,
} from "./codexVoicePreferences";

describe("Codex Voice preferences", () => {
  it("preserves server-owned voice identifiers and bounds browser device ids", () => {
    expect(normalizeCodexRealtimeVoice(" Cove ")).toBe("cove");
    expect(normalizeCodexRealtimeVoice(" Himari ")).toBe("himari");
    expect(normalizeCodexRealtimeVoice(null)).toBe("cove");
    expect(
      normalizeCodexVoicePreferences({
        voice: "maple",
        inputDeviceId: " microphone ",
        outputDeviceId: "x".repeat(513),
      }),
    ).toEqual({ voice: "maple", inputDeviceId: "microphone", outputDeviceId: "" });
  });
});
