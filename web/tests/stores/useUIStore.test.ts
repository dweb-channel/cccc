import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

function makeStorage() {
  const data = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      data.set(key, String(value));
    }),
    removeItem: vi.fn((key: string) => {
      data.delete(key);
    }),
    clear: vi.fn(() => {
      data.clear();
    }),
  };
}

const localStorageMock = makeStorage();
vi.stubGlobal("localStorage", localStorageMock);
vi.stubGlobal("window", { setTimeout, clearTimeout });

describe("useUIStore sidebar width", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorageMock.clear();
  });

  it("does not publish the same chat scroll snapshot twice", async () => {
    const mod = await import("../../src/stores/useUIStore");
    const listener = vi.fn();
    const unsubscribe = mod.useUIStore.subscribe(listener);
    const snapshot = {
      mode: "detached" as const,
      anchorId: "event-42",
      offsetPx: 80,
      updatedAt: 123,
    };

    mod.useUIStore.getState().setChatScrollSnapshot("g-demo", snapshot);
    mod.useUIStore.getState().setChatScrollSnapshot("g-demo", snapshot);

    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });
});

describe("Group voice preferences", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorageMock.clear();
  });

  it("restores each Group's mode and language after switching and reloading", async () => {
    let mod = await import("../../src/stores/useUIStore");
    mod.useUIStore
      .getState()
      .setChatVoicePreferences("A", {
        voiceCaptureMode: "document",
        voicePromptAutoRefine: true,
        voiceRecognitionLanguage: "ja-JP",
      });
    const recording = { ...mod.getChatSession("A", mod.useUIStore.getState().chatSessions) };
    mod.useUIStore
      .getState()
      .setChatVoicePreferences("B", {
        voiceCaptureMode: "instruction",
        voiceRecognitionLanguage: "zh-CN",
      });
    mod.useUIStore.getState().setChatVoicePreferences("A", { voiceCaptureMode: "prompt" });
    vi.resetModules();
    mod = await import("../../src/stores/useUIStore");
    const read = (id: string) => mod.getChatSession(id, mod.useUIStore.getState().chatSessions);
    expect(read("A")).toMatchObject({
      voiceCaptureMode: "prompt",
      voicePromptAutoRefine: true,
      voiceRecognitionLanguage: "ja-JP",
    });
    expect(read("B")).toMatchObject({
      voiceCaptureMode: "instruction",
      voicePromptAutoRefine: false,
      voiceRecognitionLanguage: "zh-CN",
    });
    expect(read("new")).toMatchObject({
      voiceCaptureMode: "prompt",
      voicePromptAutoRefine: false,
      voiceRecognitionLanguage: "",
    });
    expect(recording).toMatchObject({
      voiceCaptureMode: "document",
      voiceRecognitionLanguage: "ja-JP",
    });
  });

  it("uses safe defaults for malformed persisted preferences and keeps unrelated UI state", async () => {
    localStorageMock.setItem(
      "cccc-chat-sessions",
      JSON.stringify({
        A: {
          voiceCaptureMode: "invalid",
          voicePromptAutoRefine: "true",
          voiceRecognitionLanguage: {},
          workView: "terminals",
        },
      }),
    );
    const mod = await import("../../src/stores/useUIStore");
    expect(mod.getChatSession("A", mod.useUIStore.getState().chatSessions)).toMatchObject({
      voiceCaptureMode: "prompt",
      voicePromptAutoRefine: false,
      voiceRecognitionLanguage: "",
      workView: "terminals",
    });
  });
});
