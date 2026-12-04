import { afterEach, describe, expect, it, vi } from "vitest";
import { createInstance } from "i18next";
import en from "../../i18n/locales/en/modals.json";
import ja from "../../i18n/locales/ja/modals.json";
import zh from "../../i18n/locales/zh/modals.json";
import { codexVoiceErrorText } from "./codexVoiceControllerText";
import { realtimeProviderError } from "./codexVoiceProtocol";
import { CodexVoiceBrowserSession } from "./codexVoiceSession";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Realtime provider error diagnostics", () => {
  it("extracts nested or flat error identifiers without copying arbitrary payloads", () => {
    expect(realtimeProviderError({ type: "turn.done" })).toBeNull();
    expect(
      realtimeProviderError({
        type: "error",
        event_id: "server-event",
        error: {
          code: "rate_limit_exceeded",
          type: "invalid_request_error",
          event_id: "client-event",
          param: "content[0].text",
          message: "provider explanation",
          authorization: "must not be copied",
        },
      }),
    ).toEqual({
      code: "rate_limit_exceeded",
      type: "invalid_request_error",
      event_id: "client-event",
      param: "content[0].text",
      message: "provider explanation",
    });
    expect(realtimeProviderError({ type: "error", code: "HTTP:429", message: "limited" })).toEqual({
      code: "HTTP:429",
      type: "",
      event_id: "",
      param: "",
      message: "limited",
    });
  });

  it("reports each provider error once without disclosing private input or attributing it to the Analyst", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const code of ["rate_limit_exceeded", "invalid_event", "HTTP:429", undefined]) {
      warning.mockClear();
      const onError = vi.fn();
      const onPhase = vi.fn();
      const onAnalyst = vi.fn();
      const session = new CodexVoiceBrowserSession({
        audio: { pause: vi.fn(), srcObject: null } as unknown as HTMLAudioElement,
        preferences: { voice: "cove", inputDeviceId: "", outputDeviceId: "" },
        callbacks: {
          onError,
          onPhase,
          onAnalyst,
          onCall: vi.fn(),
          onUserTranscript: vi.fn(),
          onAssistantTranscript: vi.fn(),
          onAnalystProgress: vi.fn(),
          onAnalystResult: vi.fn(),
          onPlaybackBlocked: vi.fn(),
        },
      });
      // Inject only transport doubles; exercise the real message handler and stop path.
      const transport = session as unknown as {
        handleProviderMessage(data: string): Promise<void>;
        eventSocket: { send: (value: unknown) => boolean; close: () => void };
        stream: MediaStream;
      };
      const messages: unknown[] = [];
      const close = vi.fn();
      const stopTrack = vi.fn();
      transport.eventSocket = {
        send(value) {
          messages.push(value);
          return true;
        },
        close,
      };
      transport.stream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
      const event = JSON.stringify({
        type: "error",
        error: { code, message: "provider explanation quoting private input" },
      });
      await transport.handleProviderMessage(event);
      await transport.handleProviderMessage(event);

      expect(
        {
          errors: onError.mock.calls,
          phases: onPhase.mock.calls,
          analyst: onAnalyst.mock.calls,
          closed: close.mock.calls.length,
          stoppedTracks: stopTrack.mock.calls.length,
        },
        code || "missing code",
      ).toEqual({
        errors: [["provider_error", code]],
        phases: [["failed"]],
        analyst: [],
        closed: 1,
        stoppedTracks: 1,
      });
      expect(messages[0]).toEqual({
        type: "provider_error",
        error: { code: code || "", type: "", event_id: "", param: "" },
      });
      expect(messages.at(-1)).toEqual({ type: "stop" });
      expect(JSON.stringify(messages)).not.toContain("private input");
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning).toHaveBeenCalledWith(
        "Realtime Voice provider error",
        expect.objectContaining({ code: code || "" }),
      );
      expect(JSON.stringify(warning.mock.calls)).not.toContain("private input");
    }
  });

  it("preserves provider codes and fallback text in every supported language", async () => {
    for (const language of ["en", "zh", "ja"] as const) {
      const i18n = createInstance();
      await i18n.init({
        lng: language,
        resources: { en: { translation: en }, zh: { translation: zh }, ja: { translation: ja } },
      });
      const translate = (key: string, options?: Record<string, unknown>) =>
        String(i18n.t(key, options));
      const visible = codexVoiceErrorText(translate, "provider_error", "rate_limit_exceeded");
      expect(visible, language).toContain("rate_limit_exceeded");
      expect(visible, language).not.toContain("{{");
      expect(visible, language).not.toEqual(translate("codexVoiceErrors.unknown"));
      expect(codexVoiceErrorText(translate, "provider_error"), language).toEqual(
        translate("codexVoiceErrors.provider_error"),
      );
      expect(codexVoiceErrorText(translate, "analyst_disconnected"), language).toEqual(
        translate("codexVoiceErrors.analyst_disconnected"),
      );
    }
  });
});
