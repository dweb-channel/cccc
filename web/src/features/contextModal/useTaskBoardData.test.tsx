// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import * as api from "../../services/api";
import type { TaskPageResult, TaskPagesResult, TaskPageStatus } from "../../services/api";
import { useTaskBoardData } from "./useTaskBoardData";
import type { UseTaskBoardDataOptions } from "./taskBoardData";

vi.mock("../../services/api", () => ({
  fetchTaskPage: vi.fn(),
  fetchTaskPages: vi.fn(),
  fetchTaskById: vi.fn(),
}));

type PagesResponse = Awaited<ReturnType<typeof api.fetchTaskPages>>;

function pages(counts: Partial<Record<TaskPageStatus, number>>): PagesResponse {
  const facets: TaskPagesResult["facets"] = {
    statusCounts: {},
    blocked: 0,
    waitingUser: 0,
    pendingHandoffs: 0,
    unassigned: 0,
    assignees: [],
  };
  const result: TaskPagesResult = { pages: {}, tasksVersion: "tasksv:1", facets, taskIndex: [] };
  for (const status of ["planned", "active", "done", "archived"] as const) {
    result.pages[status] = {
      tasks: [],
      count: 0,
      totalCount: counts[status] || 0,
      totalCountKnown: true,
      offset: 0,
      limit: 30,
      hasMore: false,
      tasksVersion: result.tasksVersion,
      facets,
    } satisfies TaskPageResult;
  }
  return { ok: true, result };
}

let board: ReturnType<typeof useTaskBoardData> | null = null;
function Probe({ options }: { options: UseTaskBoardDataOptions }) {
  board = useTaskBoardData(options);
  return <div>{board.matchingCount ?? "unknown"}</div>;
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.mocked(api.fetchTaskPages).mockReset();
  vi.mocked(api.fetchTaskById).mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  board = null;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("does not present an old count after a new request fails or the group changes", async () => {
  vi.mocked(api.fetchTaskPages)
    .mockResolvedValueOnce(pages({ active: 2 }))
    .mockResolvedValueOnce({ ok: false, error: { code: "NETWORK_ERROR", message: "offline" } });
  vi.mocked(api.fetchTaskById).mockResolvedValueOnce({
    ok: true,
    result: {
      task: { id: "T99", title: "Group one detail", status: "active" },
      tasksVersion: "tasksv:1",
      deleteInfo: { allowed: true, total: 1, reason: "" },
    },
  });
  const options: UseTaskBoardDataOptions = {
    groupId: "g-one",
    isOpen: true,
    query: "",
    assignee: "__all__",
    filter: "blocked",
    includeArchived: false,
    selectedTaskId: "T99",
  };
  await act(async () => root.render(<Probe options={options} />));
  await act(async () => {
    await board?.loadTaskDetail("T99");
  });
  expect(board?.matchingCount).toBe(2);
  expect(board?.columns.active.items.map((task) => task.id)).toContain("T99");
  expect(board?.deleteInfoById["T99"]).toMatchObject({
    allowed: true,
    total: 1,
    reason: "",
    tasksVersion: "tasksv:1",
  });
  await act(async () => root.render(<Probe options={{ ...options, groupId: "g-two" }} />));
  expect(board?.error).toBe("offline");
  expect(board?.matchingCount).toBeNull();
  expect(board?.columns.active.items).toEqual([]);
  expect(board?.deleteInfoById).toEqual({});
});
