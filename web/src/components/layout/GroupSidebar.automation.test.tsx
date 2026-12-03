// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { GroupMeta } from "../../types";
import { useUIStore } from "../../stores/useUIStore";
import { GroupSidebar, type GroupSidebarProps } from "./GroupSidebar";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}));

const noop = () => {};
const sidebar: GroupSidebarProps = {
  orderedGroups: [
    { group_id: "working", title: "Working" },
    { group_id: "other", title: "Other" },
  ] as GroupMeta[],
  archivedGroupIds: [],
  selectedGroupId: "working",
  isOpen: true,
  isCollapsed: false,
  sidebarWidth: 248,
  isDark: false,
  readOnly: false,
  onSelectGroup: noop,
  onClose: noop,
  onToggleCollapse: noop,
  onResizeWidth: noop,
  onReorderSection: noop,
  onArchiveGroup: noop,
  onRestoreGroup: noop,
};

async function openMenuItem(host: HTMLElement, groupTitle: string, label: string) {
  const trigger = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
    String(button.getAttribute("aria-label") || "").includes(groupTitle),
  );
  expect(trigger).toBeDefined();
  await act(async () => trigger!.click());
  return Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]")).find((item) =>
    item.textContent?.includes(label),
  );
}

it("opens a group's Automation settings from that group's menu", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const openAutomation = vi.fn();
  try {
    await act(async () =>
      root.render(<GroupSidebar {...sidebar} onOpenGroupAutomation={openAutomation} />),
    );
    const item = await openMenuItem(host, "Other", "groupAutomation");
    expect(item).toBeDefined();
    await act(async () => item!.click());
    expect(openAutomation).toHaveBeenCalledWith("other");

    // Read-only viewers get no Automation entry.
    await act(async () =>
      root.render(<GroupSidebar {...sidebar} readOnly onOpenGroupAutomation={openAutomation} />),
    );
    expect(document.body.textContent).not.toContain("groupAutomation");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("uses a viewport-proportional mobile drawer width while keeping the desktop width variable", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<GroupSidebar {...sidebar} isCollapsed={false} />));
    const aside = host.querySelector("aside")!;
    expect(aside.classList.contains("w-[min(85vw,320px)]")).toBe(true);
    expect(aside.classList.contains("md:w-[var(--sidebar-width)]")).toBe(true);

    await act(async () => root.render(<GroupSidebar {...sidebar} isCollapsed={true} />));
    expect(aside.classList.contains("w-[60px]")).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("resizes the focused desktop sidebar with the arrow keys within its limits", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const initial = useUIStore.getState().sidebarWidth;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function Sidebar() {
    const width = useUIStore((s) => s.sidebarWidth);
    return (
      <GroupSidebar
        {...sidebar}
        orderedGroups={[]}
        selectedGroupId=""
        sidebarWidth={width}
        onResizeWidth={useUIStore.getState().setSidebarWidth}
      />
    );
  }
  try {
    useUIStore.getState().setSidebarWidth(212);
    await act(async () => root.render(<Sidebar />));
    const handle = host.querySelector<HTMLElement>('[role="separator"]')!;
    expect(handle.tabIndex).toBe(0);
    handle.focus();
    const press = (key: string) =>
      act(async () =>
        handle.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        ),
      );
    await press("ArrowLeft");
    expect(handle.getAttribute("aria-valuenow")).toBe("200");
    await press("ArrowRight");
    expect(useUIStore.getState().sidebarWidth).toBe(224);
    expect(handle.getAttribute("aria-valuenow")).toBe("224");
    expect(document.activeElement).toBe(handle);
  } finally {
    await act(async () => root.unmount());
    useUIStore.getState().setSidebarWidth(initial);
    host.remove();
  }
});

it("moves focus into the mobile drawer and returns it to the trigger on Escape", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  const trigger = document.createElement("button");
  document.body.append(trigger, host);
  const root = createRoot(host);
  const previousSmallScreen = useUIStore.getState().isSmallScreen;
  const onClose = vi.fn();
  try {
    useUIStore.getState().setSmallScreen(true);
    await act(async () =>
      root.render(<GroupSidebar {...sidebar} isOpen={false} onClose={onClose} />),
    );
    const drawer = host.querySelector("aside")!;
    expect(drawer.hasAttribute("inert")).toBe(true);
    trigger.focus();
    await act(async () => root.render(<GroupSidebar {...sidebar} onClose={onClose} />));
    const close = drawer.querySelector<HTMLButtonElement>('[aria-label="closeSidebar"]');
    await vi.waitFor(() => expect(document.activeElement).toBe(close));
    expect(drawer.getAttribute("aria-modal")).toBe("true");
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }),
    );
    expect(onClose).toHaveBeenCalledOnce();

    await act(async () =>
      root.render(<GroupSidebar {...sidebar} isOpen={false} onClose={onClose} />),
    );
    expect(document.activeElement).toBe(trigger);
    expect(drawer.hasAttribute("inert")).toBe(true);
  } finally {
    await act(async () => root.unmount());
    useUIStore.getState().setSmallScreen(previousSmallScreen);
    trigger.remove();
    host.remove();
  }
});
