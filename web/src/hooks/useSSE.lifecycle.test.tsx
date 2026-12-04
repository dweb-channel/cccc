// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as api from "../services/api";
import { useGroupStore, useUIStore } from "../stores";
import { SWITCH_RECONNECTING_GRACE_MS, useSSE } from "./useSSE";

const fixtures = vi.hoisted(() => ({
  listeners: new Map<string, (event: { data: string }) => void>(),
  sources: [] as Array<{
    url: string;
    onopen: (() => void) | null;
    onerror: (() => void) | null;
    close: () => void;
    addEventListener: (name: string, listener: (event: { data: string }) => void) => void;
  }>,
}));

vi.mock("../services/realtime/eventStream", () => ({
  openEventStream: (url: string) => {
    const source = {
      url,
      onopen: null,
      onerror: null,
      close: vi.fn(),
      addEventListener: (name: string, listener: (event: { data: string }) => void) => {
        if (url.includes("/ledger/stream")) fixtures.listeners.set(name, listener);
      },
    };
    fixtures.sources.push(source);
    return source;
  },
}));
vi.mock("./sse/reconcileLedgerTail", () => ({
  reconcileLedgerTail: vi.fn().mockResolvedValue(""),
}));
vi.mock("../services/api", () => ({
  withAuthToken: (path: string) => path,
  fetchGroup: vi.fn().mockResolvedValue({ ok: false }),
  fetchContext: vi.fn().mockResolvedValue({ ok: false }),
  invalidateContextRead: vi.fn(),
}));

const originalGroups = useGroupStore.getState();
const originalUi = useUIStore.getState();

function ledger(groupId: string) {
  const source = fixtures.sources
    .filter((s) => s.url.includes(`/groups/${groupId}/ledger/stream`))
    .at(-1);
  expect(source).toBeTruthy();
  return source!;
}

describe("useSSE switchStatus", () => {
  let connection: ReturnType<typeof useSSE>;
  let root: Root;
  const status = () => useUIStore.getState().sseStatus;

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.useFakeTimers();
    fixtures.sources.length = 0;
    fixtures.listeners.clear();
    const refreshActors = vi.fn().mockResolvedValue(undefined);
    useGroupStore.setState({ selectedGroupId: "a", actors: [], chatByGroup: {}, refreshActors });
    function Probe() {
      connection = useSSE({
        activeTabRef: { current: "chat" },
        chatAtBottomRef: { current: false },
        actorsRef: { current: [] },
      });
      return null;
    }
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Probe />));
    await act(async () => connection.connectStream("a"));
    expect(status()).toBe("connecting");
    await act(async () => ledger("a").onopen!());
    expect(status()).toBe("connected");
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    useGroupStore.setState(originalGroups, true);
    useUIStore.setState(originalUi, true);
  });

  async function switchTo(groupId: string) {
    await act(async () => {
      useGroupStore.setState({ selectedGroupId: groupId });
      connection.cleanup();
      connection.connectStream(groupId);
    });
  }

  it("reports reconnecting once a switched-to Group's stream is slower than the grace period", async () => {
    await switchTo("b");
    await act(async () => vi.advanceTimersByTime(SWITCH_RECONNECTING_GRACE_MS));
    expect(status()).toBe("connecting");
    await act(async () => ledger("b").onopen!());
    expect(status()).toBe("connected");
  });

  it("reports a failed stream at once during a switch", async () => {
    await switchTo("b");
    await act(async () => ledger("b").onerror!());
    expect(status()).toBe("disconnected");
    await act(async () => vi.advanceTimersByTime(SWITCH_RECONNECTING_GRACE_MS * 2));
    expect(status()).toBe("disconnected");
  });
});

describe("useSSE contextSync", () => {
  const originalClearTimeout = window.clearTimeout;
  let root: Root;

  function contextSync(id: string) {
    const listener = fixtures.listeners.get("ledger");
    expect(listener).toBeTruthy();
    listener!({
      data: JSON.stringify({
        id,
        kind: "context.sync",
        group_id: "a",
        data: { changes: [{ op: "task.create" }] },
      }),
    });
  }

  beforeEach(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.useFakeTimers();
    const fakeClear = window.clearTimeout;
    window.clearTimeout = function (this: unknown, id?: number) {
      if (this !== undefined && this !== window && this !== globalThis) {
        throw new TypeError("Illegal invocation");
      }
      return fakeClear(id);
    } as typeof window.clearTimeout;
    fixtures.sources.length = 0;
    fixtures.listeners.clear();
    vi.mocked(api.fetchContext).mockClear();
    useGroupStore.setState({
      selectedGroupId: "a",
      actors: [],
      chatByGroup: {},
      refreshActors: vi.fn().mockResolvedValue(undefined),
    });
    let connection: ReturnType<typeof useSSE> | null = null;
    function Probe() {
      connection = useSSE({
        activeTabRef: { current: "chat" },
        chatAtBottomRef: { current: false },
        actorsRef: { current: [] },
      });
      return null;
    }
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(<Probe />));
    await act(async () => connection!.connectStream("a"));
    await act(async () => ledger("a").onopen!());
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.useRealTimers();
    window.clearTimeout = originalClearTimeout;
    useGroupStore.setState(originalGroups, true);
  });

  it("reads the context again for every context change made elsewhere", async () => {
    const overviewReads = () =>
      vi
        .mocked(api.fetchContext)
        .mock.calls.filter(([gid, opts]) => gid === "a" && opts?.detail === "overview").length;
    const before = overviewReads();

    await act(async () => contextSync("e1"));
    await act(async () => vi.advanceTimersByTime(150));
    expect(overviewReads()).toBe(before + 1);

    await act(async () => contextSync("e2"));
    await act(async () => vi.advanceTimersByTime(150));
    expect(overviewReads()).toBe(before + 2);
  });
});
