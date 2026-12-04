// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { clearAuthToken } from "../../services/api/base";
import * as tasksApi from "../../services/api/tasks";
import { useGroupStore } from "../../stores";
import {
  ensureGroupTaskIndex,
  getGroupTaskIndexEntry,
  resetGroupTaskIndexStoreForTests,
  useGroupTaskIndex,
} from "./useGroupTaskIndex";

vi.mock("../../services/api/tasks", () => ({ fetchTaskPages: vi.fn() }));

function Probe({ groupId, enabled }: { groupId: string; enabled: boolean }) {
  const index = useGroupTaskIndex(groupId, enabled);
  return (
    <div data-ready={String(index.ready)}>
      {index.entries.map((entry) => `${entry.id}:${entry.title}:${entry.status}`).join("|")}
    </div>
  );
}

describe("useGroupTaskIndex", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const fetchTaskPages = vi.mocked(tasksApi.fetchTaskPages);

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    resetGroupTaskIndexStoreForTests();
    useGroupStore.setState({ selectedGroupId: "g1", groupContext: { tasks_version: "tasksv:1" } });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    fetchTaskPages.mockReset();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    resetGroupTaskIndexStoreForTests();
    host.remove();
  });

  it("clears cached titles and replaces in-flight work on a credential change", async () => {
    type Result = Awaited<ReturnType<typeof tasksApi.fetchTaskPages>>;
    const snapshot = (tasksVersion: string, title: string): Result => ({
      ok: true,
      result: {
        pages: {},
        tasksVersion,
        facets: {
          statusCounts: {},
          blocked: 0,
          waitingUser: 0,
          pendingHandoffs: 0,
          unassigned: 0,
          assignees: [],
        },
        taskIndex: [{ id: "T001", title, status: "active" }],
      },
    });
    let finishPrevious!: (result: Result) => void;
    let finishCurrent!: (result: Result) => void;
    fetchTaskPages
      .mockResolvedValueOnce(snapshot("tasksv:1", "Cached title"))
      .mockImplementationOnce(() => new Promise((resolve) => (finishPrevious = resolve)))
      .mockImplementationOnce(() => new Promise((resolve) => (finishCurrent = resolve)));

    await act(async () => root.render(<Probe groupId="g1" enabled />));
    expect(host.textContent).toContain("Cached title");
    await act(async () => useGroupStore.setState({ groupContext: { tasks_version: "tasksv:2" } }));
    const previous = fetchTaskPages.mock.calls[1]?.[1];
    expect(previous?.signal?.aborted).toBe(false);

    await act(async () => clearAuthToken());
    expect(previous?.signal?.aborted).toBe(true);
    expect(host.textContent).toBe("");
    expect(getGroupTaskIndexEntry("g1", "T001")).toBeNull();
    expect(fetchTaskPages).toHaveBeenCalledTimes(3);

    await act(async () => finishPrevious(snapshot("tasksv:2", "Late title")));
    expect(host.textContent).toBe("");
    ensureGroupTaskIndex("g1", "tasksv:2");
    expect(fetchTaskPages).toHaveBeenCalledTimes(3);

    await act(async () => finishCurrent(snapshot("tasksv:2", "Current title")));
    expect(host.textContent).toContain("Current title");
  });

  it("drops a stale response started before tasks_version was known and does not poll on failure", async () => {
    vi.useFakeTimers();
    try {
      const emptyFacets = {
        statusCounts: {},
        blocked: 0,
        waitingUser: 0,
        pendingHandoffs: 0,
        unassigned: 0,
        assignees: [],
      };
      useGroupStore.setState({ selectedGroupId: "g1", groupContext: null });

      let resolveInitial:
        | ((value: Awaited<ReturnType<typeof tasksApi.fetchTaskPages>>) => void)
        | undefined;
      fetchTaskPages.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInitial = resolve;
          }),
      );

      // First request starts before groupContext/tasks_version arrives, then caller disables (# closes).
      await act(async () => root.render(<Probe groupId="g1" enabled />));
      expect(fetchTaskPages).toHaveBeenCalledTimes(1);
      await act(async () => root.render(<Probe groupId="g1" enabled={false} />));

      // Known live version advances to tasksv:2 before the initial empty-version response settles.
      await act(async () => {
        useGroupStore.setState({
          selectedGroupId: "g1",
          groupContext: { tasks_version: "tasksv:2" },
        });
        resolveInitial?.({
          ok: true,
          result: {
            pages: {},
            tasksVersion: "tasksv:1",
            facets: emptyFacets,
            taskIndex: [{ id: "T001", title: "Old snapshot", status: "active" }],
          },
        });
        await Promise.resolve();
      });
      // Stale tasksv:1 snapshot must not be cached under tasksv:2.
      expect(getGroupTaskIndexEntry("g1", "T001")).toBeNull();
      expect(host.querySelector("[data-ready]")?.getAttribute("data-ready")).toBe("false");

      // Re-enabling (# reopens) triggers a fresh fetch; a failed response must NOT schedule a polling timer.
      fetchTaskPages.mockResolvedValueOnce({
        ok: false,
        error: { code: "network_error", message: "offline" },
      });
      await act(async () => root.render(<Probe groupId="g1" enabled />));
      expect(fetchTaskPages).toHaveBeenCalledTimes(2);
      await act(async () => root.render(<Probe groupId="g1" enabled={false} />));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(fetchTaskPages).toHaveBeenCalledTimes(2);

      // Next demand (re-opening #) fetches again and stores the actual response version.
      fetchTaskPages.mockResolvedValueOnce({
        ok: true,
        result: {
          pages: {},
          tasksVersion: "tasksv:2",
          facets: emptyFacets,
          taskIndex: [{ id: "T002", title: "Current snapshot", status: "active" }],
        },
      });
      await act(async () => root.render(<Probe groupId="g1" enabled />));
      expect(fetchTaskPages).toHaveBeenCalledTimes(3);
      expect(host.querySelector("[data-ready]")?.getAttribute("data-ready")).toBe("true");
      expect(host.textContent).toBe("T002:Current snapshot:active");
    } finally {
      vi.useRealTimers();
    }
  });
});
