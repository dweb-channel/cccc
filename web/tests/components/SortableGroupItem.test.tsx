// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const sortableMocks = vi.hoisted(() => ({ onKeyDown: vi.fn(), onPointerDown: vi.fn() }));

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: { "aria-roledescription": "sortable" },
    listeners: sortableMocks,
    setNodeRef: vi.fn(),
    setActivatorNodeRef: vi.fn(),
    transform: null,
    transition: undefined,
    isDragging: false,
  }),
}));

import { SortableGroupItem } from "../../src/components/layout/SortableGroupItem";
import { GroupSidebarItem } from "../../src/components/layout/GroupSidebarItem";
import { GroupMeta } from "../../src/types";

describe("SortableGroupItem", () => {
  it.each(["sortable", "archived"] as const)(
    "returns focus to the %s group after closing its context menu",
    async (kind) => {
      const host = document.createElement("div");
      document.body.append(host);
      const root = createRoot(host);
      const props = {
        group: { group_id: "g_aquant", title: "AQuant" } as GroupMeta,
        isActive: false,
        isCollapsed: false,
        menuActionLabel: "Archive group",
        onMenuAction: vi.fn(),
        onSelect: vi.fn(),
      };
      try {
        await act(async () => {
          root.render(
            kind === "sortable" ? (
              <SortableGroupItem {...props} isDark={false} />
            ) : (
              <GroupSidebarItem {...props} isArchived />
            ),
          );
        });
        const groupButton = host.querySelector<HTMLButtonElement>('button[role="button"]')!;
        await act(async () => {
          groupButton.dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
          );
        });
        const menu = document.body.querySelector<HTMLElement>('[role="menu"]')!;
        expect(menu).not.toBeNull();
        await act(async () => {
          menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        });
        expect(document.activeElement).toBe(groupButton);

        await act(async () => {
          groupButton.dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
          );
        });
        const action = document.body.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
        await act(async () => action.click());
        expect(props.onMenuAction).toHaveBeenCalledOnce();
        expect(document.activeElement).toBe(groupButton);
      } finally {
        await act(async () => root.unmount());
        host.remove();
      }
    },
  );

  it("keeps the group action available from the desktop keyboard menu shortcut", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <SortableGroupItem
          group={{ group_id: "g_aquant", title: "AQuant" } as GroupMeta}
          isActive
          isDark={false}
          isCollapsed={false}
          menuActionLabel="Archive group"
          onMenuAction={vi.fn()}
          onSelect={vi.fn()}
        />,
      );
    });

    const item = host.querySelector<HTMLElement>('[role="button"]')!;
    await act(async () => {
      item.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(
      Array.from(document.body.querySelectorAll("button")).some(
        (button) => button.textContent === "Archive group",
      ),
    ).toBe(true);

    await act(async () => root.unmount());
    host.remove();
  });

  it("offers no keyboard reorder while reordering is disabled", async () => {
    const onMoveBy = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <SortableGroupItem
          group={{ group_id: "g_aquant", title: "AQuant" } as GroupMeta}
          isActive
          isDark={false}
          isCollapsed={false}
          dragDisabled
          onMoveBy={onMoveBy}
          onSelect={vi.fn()}
        />,
      );
    });

    const item = host.querySelector<HTMLElement>('[role="button"]')!;
    expect(item.hasAttribute("aria-keyshortcuts")).toBe(false);
    await act(async () => {
      item.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(onMoveBy).not.toHaveBeenCalled();

    await act(async () => root.unmount());
    host.remove();
  });
});
