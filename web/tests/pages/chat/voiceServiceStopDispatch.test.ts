import { describe, expect, it } from "vite-plus/test";

import { isMeaningfulVoiceDispatchText } from "../../../src/pages/chat/voice-secretary/voiceServiceStopDispatch";

describe("voice service stop dispatch", () => {
  it("filters ASR noise fragments before dispatch", () => {
    expect(isMeaningfulVoiceDispatchText("")).toBe(false);
    expect(isMeaningfulVoiceDispatchText(".")).toBe(false);
    expect(isMeaningfulVoiceDispatchText("I.")).toBe(false);
    expect(isMeaningfulVoiceDispatchText("嗯。")).toBe(false);
    expect(isMeaningfulVoiceDispatchText("The.")).toBe(false);
    expect(isMeaningfulVoiceDispatchText("The. Yeah.")).toBe(false);
    expect(isMeaningfulVoiceDispatchText("Yeah. Yes.")).toBe(false);
    expect(isMeaningfulVoiceDispatchText("OK.")).toBe(false);
    expect(isMeaningfulVoiceDispatchText("帮我查天气")).toBe(true);
    expect(isMeaningfulVoiceDispatchText("summarize this")).toBe(true);
    expect(isMeaningfulVoiceDispatchText("the weather")).toBe(true);
  });
});
