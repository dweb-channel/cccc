// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH, loadSidebarWidth } from "./useUIStore";

describe("useUIStore chatFilters", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it("retains old person selections and removes obsolete role selectors", async () => {
    localStorage.setItem(
      "cccc-chat-sessions",
      JSON.stringify({
        old: { chatFilter: "user" },
        invalid: { chatSenderFilter: "actor:" },
        person: { chatSenderFilter: "actor:worker" },
        human: { chatSenderFilter: "user" },
        role: { chatSenderFilter: "foreman" },
        multiple: { chatSenderFilter: ["peer", "leader", "peer", "", null, 12] },
      }),
    );
    const { useUIStore } = await import("./useUIStore");
    const sessions = useUIStore.getState().chatSessions;
    expect(sessions.old).toMatchObject({ chatFilter: "user", chatSenderFilter: [] });
    expect(sessions.invalid.chatSenderFilter).toEqual([]);
    expect(sessions.person.chatSenderFilter).toEqual(["worker"]);
    expect(sessions.human.chatSenderFilter).toEqual(["user"]);
    expect(sessions.role.chatSenderFilter).toEqual([]);
    expect(sessions.multiple.chatSenderFilter).toEqual(["leader", "peer"]);
  });
});

describe("useUIStore pendingPrompts", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it("keeps a choice for the current page when storage is unavailable", async () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const storage = vi.spyOn(window, "localStorage", "get").mockReturnValue(blocked as Storage);
    try {
      const { useUIStore } = await import("./useUIStore");
      expect(useUIStore.getState().showPendingPrompts).toBe(true);
      useUIStore.getState().setShowPendingPrompts(false);
      expect(useUIStore.getState().showPendingPrompts).toBe(false);
    } finally {
      storage.mockRestore();
    }
  });
});

describe("useUIStore sidebarWidth", () => {
  const KEY = "cccc-sidebar-width";

  afterEach(() => localStorage.clear());

  it("opens at the 248 px default when no width is saved", () => {
    expect(SIDEBAR_DEFAULT_WIDTH).toBe(248);
    expect(SIDEBAR_MIN_WIDTH).toBe(200);
    expect(loadSidebarWidth()).toBe(SIDEBAR_DEFAULT_WIDTH);
    localStorage.setItem(KEY, "");
    expect(loadSidebarWidth()).toBe(SIDEBAR_DEFAULT_WIDTH);
    localStorage.setItem(KEY, "not-a-number");
    expect(loadSidebarWidth()).toBe(SIDEBAR_DEFAULT_WIDTH);
  });
});
