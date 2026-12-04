import { describe, expect, it } from "vite-plus/test";
import { applyOutputDevice } from "./codexVoiceMedia";

describe("Voice output device selection", () => {
  it("allows browsers without selection support and reports a failed selection", async () => {
    await expect(applyOutputDevice({} as HTMLAudioElement, "")).resolves.toBeUndefined();
    const audio = {
      setSinkId: async () => {
        throw new Error("device removed");
      },
    } as unknown as HTMLAudioElement;
    await expect(applyOutputDevice(audio, "headset")).rejects.toMatchObject({
      code: "speaker_unavailable",
    });
  });
});
