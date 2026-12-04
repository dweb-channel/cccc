// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { useAppChrome } from "./useAppChrome";

const mocks = vi.hoisted(() => ({
  ping: vi.fn(),
  session: vi.fn(),
  setAccess: vi.fn(),
  setAdmin: vi.fn(),
  entry: vi.fn(() => "/ui/assets/loaded.js"),
}));
vi.mock("../services/api", () => ({ fetchPing: mocks.ping, fetchWebAccessSession: mocks.session }));
vi.mock("../utils/runtimeBuildInfo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../utils/runtimeBuildInfo")>()),
  loadedWebEntry: mocks.entry,
}));
vi.mock("../stores", () => ({
  useUIStore: (select: (value: unknown) => unknown) =>
    select({
      canAccessGlobalSettings: null,
      setCanAccessGlobalSettings: mocks.setAccess,
      setIsWebAdmin: mocks.setAdmin,
    }),
  useGroupStore: { getState: () => ({ runtimeDetectionStatus: "loaded" }) },
  useObservabilityStore: { getState: () => ({ setRuntimeVisibilityFromSession: () => {} }) },
}));

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
  vi.restoreAllMocks();
  mocks.entry.mockReturnValue("/ui/assets/loaded.js");
});

describe("useAppChrome webUpdate", () => {
  it("notices a changed served entry on focus and reconnect without losing known state on failure", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.ping.mockReset();
    mocks.session.mockResolvedValue({ ok: true, result: { web_access_session: null } });
    const ping = (entry?: string) => ({
      ok: true,
      result: { web: { read_only: false, entry_script: entry, assets_id: "assets-a" } },
    });
    mocks.ping.mockResolvedValue(ping("/ui/assets/loaded.js"));
    const refreshGroups = vi.fn();
    let current: ReturnType<typeof useAppChrome> | undefined;
    const noop = () => {};
    function Harness({ status }: { status: "connected" | "disconnected" }) {
      current = useAppChrome({
        parseUrlDeepLink: noop,
        refreshGroups,
        setWebReadOnly: noop,
        setSmallScreen: noop,
        showError: noop,
        setDirSuggestions: noop,
        groupEditOpen: false,
        addActorOpen: false,
        editingActor: null,
        sseStatus: status,
      });
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Harness status="disconnected" />));
      expect(current?.webUpdateAvailable).toBe(false);
      mocks.ping.mockResolvedValue(ping("/ui/assets/new.js"));
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(current?.webUpdateAvailable).toBe(true);
      mocks.ping.mockResolvedValue({ ok: false });
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(current?.webUpdateAvailable).toBe(true);
      await act(async () => current?.dismissWebUpdate());
      mocks.ping.mockResolvedValue(ping("/ui/assets/new.js"));
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(current?.webUpdateAvailable).toBe(false);
      mocks.ping.mockResolvedValue(ping("/ui/assets/newer.js"));
      await act(async () => root.render(<Harness status="connected" />));
      expect(current?.webUpdateAvailable).toBe(true);
      mocks.ping.mockResolvedValue(ping(undefined));
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(current?.webUpdateAvailable).toBe(true);
      mocks.ping.mockResolvedValue(ping("/ui/assets/loaded.js"));
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(current?.webUpdateAvailable).toBe(false);
      expect(refreshGroups).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("tracks later asset-only updates without treating partial or dev identities as new builds", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.ping.mockReset();
    mocks.session.mockResolvedValue({ ok: true, result: { web_access_session: null } });
    const ping = (entry: string, assetsId?: string) => ({
      ok: true,
      result: { web: { read_only: false, entry_script: entry, assets_id: assetsId } },
    });
    mocks.ping.mockResolvedValue(ping("/ui/assets/loaded.js", "assets-a"));
    let current: ReturnType<typeof useAppChrome> | undefined;
    const noop = () => {};
    function Harness() {
      current = useAppChrome({
        parseUrlDeepLink: noop,
        refreshGroups: noop,
        setWebReadOnly: noop,
        setSmallScreen: noop,
        showError: noop,
        setDirSuggestions: noop,
        groupEditOpen: false,
        addActorOpen: false,
        editingActor: null,
      });
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const recheck = async (entry: string, assetsId?: string) => {
      mocks.ping.mockResolvedValue(ping(entry, assetsId));
      await act(async () => window.dispatchEvent(new Event("focus")));
    };
    try {
      await act(async () => root.render(<Harness />));
      expect(current?.webUpdateAvailable).toBe(false);
      await recheck("/ui/assets/loaded.js", "assets-b");
      expect(current?.webUpdateAvailable).toBe(true);
      await act(async () => current?.dismissWebUpdate());
      await recheck("/ui/assets/loaded.js", "assets-b");
      expect(current?.webUpdateAvailable).toBe(false);
      await recheck("/ui/assets/loaded.js");
      expect(current?.webUpdateAvailable).toBe(false);
      await recheck("/ui/assets/loaded.js", "assets-c");
      expect(current?.webUpdateAvailable).toBe(true);
      await recheck("/ui/assets/loaded.js");
      expect(current?.webUpdateAvailable).toBe(true);
      await recheck("/ui/assets/loaded.js", "assets-a");
      expect(current?.webUpdateAvailable).toBe(false);

      await recheck("/ui/assets/new.js", "new-assets-a");
      expect(current?.webUpdateAvailable).toBe(true);
      await act(async () => current?.dismissWebUpdate());
      await recheck("/ui/assets/new.js", "new-assets-b");
      expect(current?.webUpdateAvailable).toBe(true);

      mocks.entry.mockReturnValue("/ui/src/main.tsx");
      await recheck("/ui/assets/new.js", "new-assets-c");
      expect(current?.webUpdateAvailable).toBe(true);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});

describe("useAppChrome mode", () => {
  it("tracks the authenticated administrator separately from bootstrap settings access", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.setAccess.mockClear();
    mocks.setAdmin.mockClear();
    mocks.ping.mockResolvedValue({ ok: true, result: { web: { read_only: false } } });
    mocks.session.mockResolvedValue({
      ok: true,
      result: { web_access_session: { is_admin: false, can_access_global_settings: true } },
    });
    const noop = () => {};
    function Harness() {
      useAppChrome({
        parseUrlDeepLink: noop,
        refreshGroups: noop,
        setWebReadOnly: noop,
        setSmallScreen: noop,
        showError: noop,
        setDirSuggestions: noop,
        groupEditOpen: false,
        addActorOpen: false,
        editingActor: null,
      });
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Harness />));
      expect(mocks.setAccess).toHaveBeenLastCalledWith(true);
      expect(mocks.setAdmin).toHaveBeenLastCalledWith(false);
      mocks.session.mockResolvedValue({
        ok: true,
        result: { web_access_session: { is_admin: true, can_access_global_settings: true } },
      });
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(mocks.setAdmin).toHaveBeenLastCalledWith(true);
      const successfulProbes = mocks.setAdmin.mock.calls.length;
      mocks.session.mockRejectedValue(new Error("offline"));
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(mocks.setAdmin).toHaveBeenCalledTimes(successfulProbes);
      mocks.session.mockResolvedValue({ ok: false, error: { code: "unauthorized" } });
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(mocks.setAdmin).toHaveBeenLastCalledWith(false);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("does not expose the mode until ping confirms it, and retries a failed probe", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    mocks.ping.mockReset();
    mocks.session.mockResolvedValue({ ok: true, result: { web_access_session: null } });
    mocks.ping.mockResolvedValueOnce({ ok: false });
    mocks.ping.mockResolvedValueOnce({ ok: true, result: { web: { read_only: true } } });
    const setReadOnly = vi.fn();
    let known = false;
    const noop = () => {};
    function Harness() {
      const value = useAppChrome({
        parseUrlDeepLink: noop,
        refreshGroups: noop,
        setWebReadOnly: setReadOnly,
        setSmallScreen: noop,
        showError: noop,
        setDirSuggestions: noop,
        groupEditOpen: false,
        addActorOpen: false,
        editingActor: null,
      });
      known = value.webModeKnown;
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Harness />));
      expect(known).toBe(false);
      expect(setReadOnly).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      expect(setReadOnly).toHaveBeenCalledWith(true);
      expect(known).toBe(true);
      expect(mocks.ping).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
    expect(vi.getTimerCount()).toBe(0);
  });

  it("remembers a dismissed version pair across page loads and other tabs", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.ping.mockReset();
    mocks.session.mockResolvedValue({ ok: true, result: { web_access_session: null } });
    mocks.ping.mockResolvedValue({
      ok: true,
      result: { version: "0.4.45", daemon: { version: "0.4.44" }, web: { read_only: false } },
    });
    const key = "cccc.daemonVersionMismatch.dismissed";
    const pair = JSON.stringify(["0.4.45", "0.4.44"]);
    window.localStorage.setItem(key, pair);
    let current: ReturnType<typeof useAppChrome> | undefined;
    const noop = () => {};
    function Harness() {
      current = useAppChrome({
        parseUrlDeepLink: noop,
        refreshGroups: noop,
        setWebReadOnly: noop,
        setSmallScreen: noop,
        showError: noop,
        setDirSuggestions: noop,
        groupEditOpen: false,
        addActorOpen: false,
        editingActor: null,
      });
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Harness />));
      expect(current?.daemonVersionMismatch).toBeNull();
      window.localStorage.setItem(key, JSON.stringify(["0.4.45", "0.4.43"]));
      await act(async () => window.dispatchEvent(new StorageEvent("storage", { key })));
      expect(current?.daemonVersionMismatch?.daemonVersion).toBe("0.4.44");
      window.localStorage.setItem(key, pair);
      await act(async () => window.dispatchEvent(new StorageEvent("storage", { key })));
      expect(current?.daemonVersionMismatch).toBeNull();
      window.localStorage.clear();
      await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: null })));
      expect(current?.daemonVersionMismatch?.daemonVersion).toBe("0.4.44");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("keeps dismissal for the current page if browser storage is unavailable", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.ping.mockReset();
    mocks.session.mockResolvedValue({ ok: true, result: { web_access_session: null } });
    mocks.ping.mockResolvedValue({
      ok: true,
      result: { version: "0.4.45", daemon: { version: "0.4.44" }, web: { read_only: false } },
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("unavailable");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("unavailable");
    });
    let current: ReturnType<typeof useAppChrome> | undefined;
    const noop = () => {};
    function Harness() {
      current = useAppChrome({
        parseUrlDeepLink: noop,
        refreshGroups: noop,
        setWebReadOnly: noop,
        setSmallScreen: noop,
        showError: noop,
        setDirSuggestions: noop,
        groupEditOpen: false,
        addActorOpen: false,
        editingActor: null,
      });
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Harness />));
      expect(current?.daemonVersionMismatch?.daemonVersion).toBe("0.4.44");
      await act(async () => current?.dismissDaemonVersionMismatch());
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(current?.daemonVersionMismatch).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("does not let an older ping overwrite a newer version result", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.ping.mockReset();
    mocks.session.mockResolvedValue({ ok: true, result: { web_access_session: null } });
    const replies: Array<(response: unknown) => void> = [];
    mocks.ping.mockImplementation(() => new Promise((resolve) => replies.push(resolve)));
    let current: ReturnType<typeof useAppChrome> | undefined;
    const noop = () => {};
    function Harness() {
      current = useAppChrome({
        parseUrlDeepLink: noop,
        refreshGroups: noop,
        setWebReadOnly: noop,
        setSmallScreen: noop,
        showError: noop,
        setDirSuggestions: noop,
        groupEditOpen: false,
        addActorOpen: false,
        editingActor: null,
      });
      return null;
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<Harness />));
      await act(async () => window.dispatchEvent(new Event("focus")));
      expect(replies).toHaveLength(2);
      await act(async () =>
        replies[1]?.({
          ok: true,
          result: { version: "0.4.45", daemon: { version: "0.4.44" }, web: { read_only: false } },
        }),
      );
      expect(current?.daemonVersionMismatch?.daemonVersion).toBe("0.4.44");
      await act(async () =>
        replies[0]?.({
          ok: true,
          result: { version: "0.4.45", daemon: { version: "0.4.45" }, web: { read_only: false } },
        }),
      );
      expect(current?.daemonVersionMismatch?.daemonVersion).toBe("0.4.44");
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
