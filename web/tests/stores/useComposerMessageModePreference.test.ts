import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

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

describe("composer message mode preference", () => {
  let storage: ReturnType<typeof makeStorage>;

  beforeEach(() => {
    vi.resetModules();
    storage = makeStorage();
    vi.stubGlobal("localStorage", storage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("defaults each reply to Send without overwriting the new-message preference", async () => {
    const mod = await import("../../src/stores/useComposerStore");
    const store = mod.useComposerStore;

    store.getState().setMessageMode("mail");
    store.getState().setReplyTarget({ eventId: "event-1", by: "peer1", text: "question" });
    expect(store.getState()).toMatchObject({ preferredMessageMode: "mail", messageMode: "send" });

    store.getState().setMessageMode("mail");
    expect(store.getState()).toMatchObject({ preferredMessageMode: "mail", messageMode: "mail" });
    expect(storage.getItem(mod.COMPOSER_MESSAGE_MODE_STORAGE_KEY)).toBe("mail");

    store.getState().setMessageMode("request_reply");
    expect(store.getState()).toMatchObject({ preferredMessageMode: "mail", messageMode: "send" });

    store.getState().setReplyTarget(null);
    expect(store.getState()).toMatchObject({ preferredMessageMode: "mail", messageMode: "mail" });
  });

  it("falls back safely when browser storage is unavailable", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("storage unavailable");
      },
      setItem: () => {
        throw new Error("storage unavailable");
      },
    });

    const mod = await import("../../src/stores/useComposerStore");
    expect(mod.useComposerStore.getState().preferredMessageMode).toBe("send");
    expect(() => mod.useComposerStore.getState().setMessageMode("mail")).not.toThrow();
    expect(mod.useComposerStore.getState()).toMatchObject({
      preferredMessageMode: "mail",
      messageMode: "mail",
    });
    expect(warning).toHaveBeenCalledTimes(2);
  });
});
