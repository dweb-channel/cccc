import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  fetchVoiceAssistantStatus,
  fetchVoiceAssistantWorkspace,
  startPresentationBrowserSurfaceSession,
  transcribeVoiceAssistantAudio,
  updateVoiceAssistantRecordingLease,
} from "./groups";
import { setAuthToken } from "./base";
import {
  fetchVoiceAssistantDocumentContent,
  retryVoiceAssistantTranscriptPersistence,
} from "./voiceSecretary";

describe("Presentation browser session", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setAuthToken("");
  });

  it("requests browser session reuse only for an explicit true option", async () => {
    vi.stubGlobal("window", { location: { search: "" } });
    const url = "https://example.test/start";
    const payload = {
      ok: true,
      result: {
        group_id: "g",
        browser_surface: {
          active: true,
          state: "ready",
          url: "https://example.test/next",
          initial_url: url,
        },
      },
    };
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(JSON.stringify(payload)));
    const request = { by: "user", slot: "slot-1", url, width: 1280, height: 800 };
    for (const reuseExistingSession of [undefined, false, true]) {
      fetch.mockClear();
      const response = await startPresentationBrowserSurfaceSession("g", {
        slotId: "slot-1",
        url,
        reuseExistingSession,
      });
      const row = `reuseExistingSession=${String(reuseExistingSession)}`;
      expect(response.ok && response.result.browser_surface.initial_url, row).toBe(url);
      const [, init] = fetch.mock.calls[0];
      expect(JSON.parse(String(init?.body)), row).toEqual(
        reuseExistingSession ? { ...request, reuse_existing: true } : request,
      );
    }
  });
});

describe("assistant API helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps a no-change Prompt receipt with empty text", async () => {
    vi.stubGlobal("window", { location: { search: "" } });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          result: {
            group_id: "g1",
            prompt_draft: {
              request_id: "r-unchanged",
              status: "no_change",
              draft_text: "",
              composer_snapshot_hash: "original",
            },
          },
        }),
      ),
    );
    const response = await fetchVoiceAssistantStatus("g1", { promptRequestId: "r-unchanged" });
    expect(response.ok).toBe(true);
    if (response.ok)
      expect(response.result.prompt_draft).toMatchObject({
        request_id: "r-unchanged",
        status: "no_change",
        draft_text: "",
        composer_snapshot_hash: "original",
      });
  });

  it("still rejects empty text when the result promises a Prompt candidate", async () => {
    vi.stubGlobal("window", { location: { search: "" } });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          result: {
            group_id: "g1",
            prompt_draft: { request_id: "r-empty", status: "pending", draft_text: "" },
          },
        }),
      ),
    );
    const response = await fetchVoiceAssistantStatus("g1", { promptRequestId: "r-empty" });
    expect(response.ok).toBe(true);
    if (response.ok) expect(response.result.prompt_draft).toBeUndefined();
  });

  it("requests the Voice Secretary workspace view", async () => {
    vi.stubGlobal("window", { location: { search: "" } });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: true,
            result: {
              group_id: "g1",
              assistant: {
                assistant_id: "voice_secretary",
                kind: "voice_secretary",
                enabled: true,
              },
              documents: [],
              service_runtime: { runtime_id: "sherpa_onnx_streaming", status: "ready" },
            },
          }),
        ),
      );

    await fetchVoiceAssistantWorkspace("g1", { promptRequestId: "r2" });

    const url = String(fetchMock.mock.calls[0]?.[0] || "");
    expect(url).toContain("/api/v1/groups/g1/assistants/voice_secretary");
    expect(url).toContain("prompt_request_id=r2");
    expect(url).toContain("view=voice_workspace");
  });

  it("requests one Voice Secretary document with content", async () => {
    vi.stubGlobal("window", { location: { search: "" } });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: true,
            result: {
              group_id: "g1",
              documents: [
                {
                  document_id: "d1",
                  document_path: "docs/voice-secretary/a.md",
                  title: "A",
                  status: "active",
                  content: "body",
                },
              ],
            },
          }),
        ),
      );

    const resp = await fetchVoiceAssistantDocumentContent("g1", "docs/voice-secretary/a.md");

    const url = String(fetchMock.mock.calls[0]?.[0] || "");
    expect(url).toContain("/api/v1/groups/g1/assistants/voice_secretary/documents");
    expect(url).toContain("document_path=docs%2Fvoice-secretary%2Fa.md");
    expect(url).toContain("include_content=true");
    expect(resp.ok && resp.result.document?.content).toBe("body");
  });

  it("uploads Voice Secretary audio as a binary request body", async () => {
    vi.stubGlobal("window", { location: { search: "" } });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: { group_id: "g1", transcript: "ok" } })),
      );
    const audio = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/pcm" });

    await transcribeVoiceAssistantAudio("g1", { audio, language: "zh-CN", by: "user" });

    const [url, init] = fetchMock.mock.calls[0] || [];
    expect(String(url)).toContain("language=zh-CN");
    expect(String(url)).toContain("by=user");
    expect(init?.body).toBe(audio);
    expect(new Headers(init?.headers).get("content-type")).toBe("audio/pcm");
  });

  it("sends idempotent final revisions for the local and external recognition backends", async () => {
    vi.stubGlobal("window", { location: { search: "" } });
    const response = { ok: true, result: { group_id: "g1", session_id: "session-1" } };
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(JSON.stringify(response)));
    const base = {
      sessionId: "session-1",
      documentPath: "docs/voice-secretary/meeting.md",
      text: "最终文本。",
      language: "zh-CN",
    };
    const backends = [
      { input: undefined, modelId: "sense-voice", wire: "assistant_service_local_asr_final" },
      {
        input: "external_provider_asr_final",
        modelId: "bailian:fun-asr-realtime",
        wire: "external_provider_asr_final",
      },
    ];
    for (const { input, modelId, wire } of backends) {
      fetch.mockClear();
      await retryVoiceAssistantTranscriptPersistence("g1", {
        ...base,
        modelId,
        recognitionBackend: input,
      });
      const [, init] = fetch.mock.calls[0] || [];
      const body = JSON.parse(String(init?.body || "{}"));
      expect(body, modelId).toMatchObject({
        segment_id: "final-asr",
        transcript_stage: "final",
        revision_only: true,
        supersede_stage: "live",
        source_model_id: modelId,
        trigger: { recognition_backend: wire },
      });
    }
  });

  it("sends the direct composer target with a recording lease", async () => {
    vi.stubGlobal("window", { location: { search: "" } });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            ok: true,
            result: { group_id: "g1", action: "acquire", acquired: true, lease: {} },
          }),
        ),
      );

    await updateVoiceAssistantRecordingLease("g1", {
      action: "acquire",
      ownerId: "owner-1",
      captureMode: "prompt",
      recognitionBackend: "assistant_service_local_asr",
      dispatchTarget: "composer",
    });

    const [, init] = fetchMock.mock.calls[0] || [];
    const body = JSON.parse(String(init?.body || "{}"));
    expect(body.dispatch_target).toBe("composer");
  });
});
