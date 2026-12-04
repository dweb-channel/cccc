import { describe, expect, it } from "vite-plus/test";
import { isRuntimeSurfaceActorVisible } from "../../src/utils/runtimeVisibility";

describe("runtimeVisibility", () => {
  const voice = { id: "voice-secretary", internal_kind: "voice_secretary" };
  const legacy = { id: "legacy-internal", internal_kind: "legacy" };

  it("applies assistant runtime visibility to Voice Secretary", () => {
    expect(
      isRuntimeSurfaceActorVisible(voice, {
        peerRuntimeVisibility: "visible",
        assistantRuntimeVisibility: "hidden",
      }),
    ).toBe(false);
    expect(
      isRuntimeSurfaceActorVisible(legacy, {
        peerRuntimeVisibility: "visible",
        assistantRuntimeVisibility: "visible",
      }),
    ).toBe(false);
  });
});
