import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_LIVE_SERVICE_MODEL_ID,
  DEFAULT_SERVICE_MODEL_ID,
  effectiveServiceModelId,
  resolveServiceModelRuntimeId,
} from "../../../src/pages/chat/voice-secretary/voiceServiceModelRuntime";
import { resolveVoiceServiceReadiness } from "../../../src/pages/chat/voice-secretary/voiceServiceReadiness";

describe("voiceServiceReadiness", () => {
  it("resolves model runtime metadata with a streaming fallback", () => {
    expect(
      resolveServiceModelRuntimeId(
        {
          assistant_id: "voice_secretary",
          kind: "voice_secretary",
          enabled: true,
          lifecycle: "idle",
          config: { service_model_id: "removed_heavy_asr_model" },
        },
        {},
      ),
    ).toBe("sherpa_onnx_streaming");

    expect(
      resolveServiceModelRuntimeId(
        {
          assistant_id: "voice_secretary",
          kind: "voice_secretary",
          enabled: true,
          lifecycle: "idle",
          config: { service_model_id: "custom_sherpa_model" },
        },
        {
          custom_sherpa_model: {
            model_id: "custom_sherpa_model",
            runtime_id: "sherpa_onnx_streaming",
          },
        },
      ),
    ).toBe("sherpa_onnx_streaming");
  });

  it("keeps the live Paraformer model id separate from the final SenseVoice default", () => {
    expect(effectiveServiceModelId("")).toBe(DEFAULT_SERVICE_MODEL_ID);
    expect(effectiveServiceModelId(DEFAULT_LIVE_SERVICE_MODEL_ID)).toBe(
      DEFAULT_LIVE_SERVICE_MODEL_ID,
    );
  });
});

it("routes external ASR through service capture with and without configuration", () => {
  for (const configured of [true, false]) {
    const readiness = resolveVoiceServiceReadiness({
      assistant: {
        assistant_id: "voice_secretary",
        kind: "voice_secretary",
        enabled: false,
        lifecycle: "idle",
        health: { service: { ready: configured, provider: "bailian" } },
        config: { recognition_backend: "external_provider_asr" },
      },
    });
    expect(readiness, JSON.stringify([configured])).toMatchObject({
      serviceAsrReady: true,
      serviceAsrConfigured: configured,
      assistantEnabled: false,
    });
  }
});
