import { describe, expect, it } from "vite-plus/test";
import type { Task } from "../../../src/types";
import {
  createTaskColumnPages,
  removeTaskDetail,
  shouldRefreshTaskRevision,
} from "../../../src/features/contextModal/taskBoardData";

const task = (id: string, status: string = "planned"): Task => ({ id, title: id, status });

describe("task board paging model", () => {
  it("refreshes only toward a newer canonical task revision", () => {
    expect(shouldRefreshTaskRevision("tasksv:3", "tasksv:4")).toBe(true);
    expect(shouldRefreshTaskRevision("tasksv:4", "tasksv:3")).toBe(false);
    expect(shouldRefreshTaskRevision("opaque-a", "opaque-b")).toBe(true);
  });

  it("removes a missing exact task without changing the server cursor", () => {
    const columns = createTaskColumnPages();
    columns.planned = {
      items: [task("T010"), task("T999")],
      totalCount: 40,
      nextOffset: 30,
      hasMore: true,
      loading: false,
    };

    const next = removeTaskDetail(columns, "T999");

    expect(next.planned.items.map((item) => item.id)).toEqual(["T010"]);
    expect(next.planned.totalCount).toBe(40);
    expect(next.planned.nextOffset).toBe(30);
  });
});
