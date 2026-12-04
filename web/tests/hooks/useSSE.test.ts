import { describe, expect, it, vi } from "vite-plus/test";

const { localStorageMock } = vi.hoisted(() => {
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

  const storage = makeStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", {
    setTimeout,
    clearTimeout,
    localStorage: storage,
    location: { search: "", hash: "" },
  });
  return { localStorageMock: storage };
});

import {
  GROUP_STREAMS_HIDDEN_DISCONNECT_GRACE_MS,
  getGroupStreamsHiddenDisconnectDelayMs,
  shouldStartGroupStreams,
} from "../../src/hooks/useSSE";

void localStorageMock;

describe("computeGroupRuntimeFromActorActivityUpdate", () => {
  it("starts group SSE only while visible and releases hidden-tab connections immediately", () => {
    expect(shouldStartGroupStreams(false)).toBe(true);
    expect(shouldStartGroupStreams(true)).toBe(false);
    expect(getGroupStreamsHiddenDisconnectDelayMs(false)).toBeNull();
    expect(getGroupStreamsHiddenDisconnectDelayMs(true)).toBe(
      GROUP_STREAMS_HIDDEN_DISCONNECT_GRACE_MS,
    );
    expect(GROUP_STREAMS_HIDDEN_DISCONNECT_GRACE_MS).toBe(0);
  });
});
