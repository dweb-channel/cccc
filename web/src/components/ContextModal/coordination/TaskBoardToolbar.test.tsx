// @vitest-environment happy-dom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createContextModalUi } from "../ui";
import { TaskBoardToolbar } from "./TaskBoardToolbar";

describe("TaskBoardToolbar lcd", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

  let host: HTMLDivElement;
  let root: Root;
  let props: ComponentProps<typeof TaskBoardToolbar>;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    props = {
      tr: (key, fallback) => fallback || key,
      ui: createContextModalUi(false),
      syncBusy: false,
      taskQuery: "",
      assigneeFilter: "__all__",
      assigneeOptions: ["worker"],
      taskFilter: "all",
      tasksSummary: { total: 5 },
      attentionCounts: { blocked: 1, waitingUser: 0, pendingHandoffs: 0 },
      unassignedCount: 0,
      hasArchivedTasks: true,
      archivedExpanded: false,
      onTaskQueryChange: vi.fn(),
      onAssigneeFilterChange: vi.fn(),
      onTaskFilterChange: vi.fn(),
      onClearFilters: vi.fn(),
      onArchivedExpandedChange: vi.fn(),
    };
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("pads the scroller by the pinned layer's measured height until it goes", () => {
    const heights = { sticky: 111.375, jump: 40 };
    const rect = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const height = this.hasAttribute("data-taskboard-sticky")
          ? heights.sticky
          : this.hasAttribute("data-taskboard-jump-layer")
            ? heights.jump
            : 0;
        return new DOMRect(0, 0, 0, height);
      });
    try {
      const inScroller = (key: string) =>
        act(() =>
          root.render(
            <div key={key} data-context-scroll="">
              <TaskBoardToolbar {...props} jump={<nav />} />
            </div>,
          ),
        );
      const pinned = (scroll: HTMLElement) =>
        scroll.style.getPropertyValue("--taskboard-pinned-height");

      inScroller("desktop");
      const desktop = host.querySelector<HTMLElement>("[data-context-scroll]")!;
      expect(pinned(desktop)).toBe("112px");

      // A phone pins only the jump layer; the outer layer has no box there.
      heights.sticky = 0;
      heights.jump = 52.5;
      inScroller("phone");
      expect(pinned(desktop)).toBe("");
      const phone = host.querySelector<HTMLElement>("[data-context-scroll]")!;
      expect(pinned(phone)).toBe("53px");

      act(() => root.render(null));
      expect(pinned(phone)).toBe("");
    } finally {
      rect.mockRestore();
    }
  });
});
