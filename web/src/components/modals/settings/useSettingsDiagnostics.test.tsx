// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { TFunction } from "i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useSettingsDiagnostics } from "./useSettingsDiagnostics";

const api = vi.hoisted(() => ({
  tail: vi.fn(),
  snapshot: vi.fn(),
  logs: vi.fn(),
  clearTail: vi.fn(),
  clearLogs: vi.fn(),
  fetchObservability: vi.fn(),
  updateObservability: vi.fn(),
  fetchPing: vi.fn(),
  previewRegistryReconcile: vi.fn(),
}));
vi.mock("../../../services/api", async (original) => ({
  ...(await original<typeof import("../../../services/api")>()),
  fetchActors: async (group: string) => ({
    ok: true,
    result: { actors: [{ id: `${group}-actor-1` }, { id: `${group}-actor-2` }] },
  }),
  fetchTerminalTail: api.tail,
  fetchDebugSnapshot: api.snapshot,
  fetchLogTail: api.logs,
  clearTerminalTail: api.clearTail,
  clearLogs: api.clearLogs,
  fetchObservability: api.fetchObservability,
  updateObservability: api.updateObservability,
  fetchPing: api.fetchPing,
  previewRegistryReconcile: api.previewRegistryReconcile,
}));

const t = ((key: string) => key) as TFunction<"settings">;
let current: ReturnType<typeof useSettingsDiagnostics>;
function Probe({
  group = "A",
  open = true,
  scope = "group",
  globalTab = "account",
}: {
  group?: string;
  open?: boolean;
  scope?: "group" | "global";
  globalTab?: "account" | "developer";
}) {
  current = useSettingsDiagnostics({
    isOpen: open,
    groupId: group,
    scope,
    groupTab: "transcript",
    globalTab,
    hasSettingsTarget: false,
    canAccessGlobalSettings: true,
    t,
  });
  return null;
}
function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
type Channel = "tail" | "snapshot" | "logs";
const channels: Channel[] = ["tail", "snapshot", "logs"];
const read = (channel: Channel) =>
  channel === "tail"
    ? current.loadTerminalTail()
    : channel === "snapshot"
      ? current.loadDebugSnapshot()
      : current.loadLogTail();
const text = (channel: Channel) =>
  channel === "tail"
    ? current.tailText
    : channel === "snapshot"
      ? current.debugSnapshot
      : current.logText;
const busy = (channel: Channel) =>
  channel === "tail"
    ? current.tailBusy
    : channel === "snapshot"
      ? current.debugSnapshotBusy
      : current.logBusy;
const error = (channel: Channel) =>
  channel === "tail"
    ? current.tailErr
    : channel === "snapshot"
      ? current.debugSnapshotErr
      : current.logErr;
const response = (channel: Channel, value: string) => ({
  ok: true,
  result:
    channel === "tail"
      ? { text: value, hint: `${value} hint` }
      : channel === "snapshot"
        ? { fixture: value }
        : { lines: [value] },
});

describe("settings diagnostics request ownership", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const render = (
    group = "A",
    open = true,
    scope: "group" | "global" = "group",
    globalTab: "account" | "developer" = "account",
  ) =>
    act(async () =>
      root.render(<Probe group={group} open={open} scope={scope} globalTab={globalTab} />),
    );
  const start = async (channel: Channel) => {
    let pending!: Promise<void>;
    await act(async () => {
      pending = read(channel);
    });
    return { pending };
  };
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.resetAllMocks();
    for (const channel of channels)
      api[channel].mockResolvedValue(response(channel, "current result"));
    api.clearTail.mockResolvedValue({ ok: true, result: {} });
    api.clearLogs.mockResolvedValue({ ok: true, result: {} });
    api.fetchObservability.mockResolvedValue({
      ok: true,
      result: { observability: { developer_mode: false } },
    });
    api.updateObservability.mockImplementation(async (args: { developerMode: boolean }) => ({
      ok: true,
      result: { observability: { developer_mode: args.developerMode } },
    }));
    api.fetchPing.mockResolvedValue({ ok: true, result: { version: "0.4.60" } });
    api.previewRegistryReconcile.mockResolvedValue({
      ok: true,
      result: {
        dry_run: true,
        scanned_groups: 1,
        missing_group_ids: [],
        corrupt_group_ids: [],
        removed_group_ids: [],
        removed_default_scope_keys: [],
      },
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it.each(channels)("clears already displayed %s when the Group changes", async (channel) => {
    await render();
    await act(async () => read(channel));
    expect(text(channel)).toContain("current result");
    await render("B");
    expect(text(channel)).toBe("");
    expect(error(channel)).toBe("");
    expect(busy(channel)).toBe(false);
  });

  it.each(
    channels.flatMap((channel) =>
      ["success", "failure"].map((outcome) => [channel, outcome] as const),
    ),
  )("rejects A's late %s %s after switching to B", async (channel, outcome) => {
    await render();
    const old = deferred();
    api[channel].mockReturnValueOnce(old.promise);
    const { pending } = await start(channel);
    expect(busy(channel)).toBe(true);
    await render("B");
    expect(current.tailActorId).toBe("B-actor-1");
    expect(busy(channel)).toBe(false);
    await act(async () => {
      if (outcome === "success") old.resolve(response(channel, "A-only result"));
      else old.reject(new Error("A-only error"));
      await pending;
    });
    expect(text(channel)).toBe("");
    expect(error(channel)).toBe("");
    expect(busy(channel)).toBe(false);
  });

  it.each(channels)(
    "does not let a closed modal's %s response affect its next opening",
    async (channel) => {
      await render();
      const old = deferred();
      api[channel].mockReturnValueOnce(old.promise);
      const { pending } = await start(channel);
      await render("A", false);
      expect(busy(channel)).toBe(false);
      await render("A");
      await act(async () => {
        old.resolve(response(channel, "closed visit"));
        await pending;
      });
      expect(text(channel)).toBe("");
      expect(busy(channel)).toBe(false);
    },
  );

  it("does not restore a snapshot after the user clears it during a read", async () => {
    await render();
    const old = deferred();
    api.snapshot.mockReturnValueOnce(old.promise);
    const { pending } = await start("snapshot");
    await act(async () => current.clearDebugSnapshot());
    expect(current.debugSnapshotBusy).toBe(false);
    await act(async () => {
      old.resolve(response("snapshot", "cleared result"));
      await pending;
    });
    expect(current.debugSnapshot).toBe("");
  });

  it.each(["tail", "logs"] as const)(
    "does not let A's completed %s clear erase B's result",
    async (channel) => {
      await render();
      await act(async () => current.setDeveloperMode(true));
      await act(async () => current.handleSaveObservability());
      const old = deferred();
      (channel === "tail" ? api.clearTail : api.clearLogs).mockReturnValueOnce(old.promise);
      let pending!: Promise<void>;
      await act(async () => {
        pending = channel === "tail" ? current.clearTail() : current.handleClearLogs();
      });
      await render("B");
      await act(async () => read(channel));
      await act(async () => {
        old.resolve({ ok: true, result: {} });
        await pending;
      });
      expect(text(channel)).toBe("current result");
      expect(busy(channel)).toBe(false);
    },
  );

  it("does not fetch log tail when developer mode is toggled in draft before saving", async () => {
    await render("A", true, "global", "developer");
    expect(api.fetchObservability).toHaveBeenCalledTimes(1);
    expect(api.logs).not.toHaveBeenCalled();
    expect(current.developerMode).toBe(false);
    expect(current.savedDeveloperMode).toBe(false);

    // Flipping the toggle in the draft must not trigger tail_logs or clearLogs yet.
    await act(async () => current.setDeveloperMode(true));
    expect(current.developerMode).toBe(true);
    expect(current.savedDeveloperMode).toBe(false);
    expect(api.logs).not.toHaveBeenCalled();

    await act(async () => current.setLogComponent("web"));
    expect(api.logs).not.toHaveBeenCalled();

    await act(async () => current.handleClearLogs());
    expect(api.clearLogs).not.toHaveBeenCalled();

    // Once saved, daemon developer_mode is on and log tail loads automatically.
    await act(async () => current.handleSaveObservability());
    expect(current.savedDeveloperMode).toBe(true);
    expect(api.logs).toHaveBeenCalledTimes(1);
    expect(api.logs).toHaveBeenLastCalledWith("web", "A", 200);

    // Turning it off and saving disables automatic tail_logs again.
    api.logs.mockClear();
    await act(async () => current.setDeveloperMode(false));
    await act(async () => current.handleSaveObservability());
    expect(current.savedDeveloperMode).toBe(false);
    await act(async () => current.setLogComponent("daemon"));
    expect(api.logs).not.toHaveBeenCalled();
  });
});
