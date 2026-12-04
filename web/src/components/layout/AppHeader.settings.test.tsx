// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { AppHeader, type AppHeaderProps } from "./AppHeader";

import { useUIStore } from "../../stores/useUIStore";
import { useModalStore } from "../../stores/useModalStore";
import type { Theme } from "../../types";

const { changeLanguage } = vi.hoisted(() => ({ changeLanguage: vi.fn() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", resolvedLanguage: "en", changeLanguage },
  }),
}));

const noop = () => undefined;
const props: AppHeaderProps = {
  theme: "light",
  textScale: 100,
  onThemeChange: noop,
  onTextScaleChange: noop,
  selectedGroupId: "group-1",
  groupDoc: null,
  selectedGroupRunning: true,
  selectedGroupRuntimeStatus: null,
  sseStatus: "connected",
  onOpenSidebar: noop,
  onOpenGroupEdit: noop,
  onOpenSearch: noop,
  onOpenContext: noop,
  onOpenSettings: noop,
  canAccessAccount: true,
  onOpenAccount: noop,
  onOpenMobileMenu: noop,
};
let root: Root;
let host: HTMLDivElement;

async function mount(overrides: Partial<AppHeaderProps> = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<AppHeader {...props} {...overrides} />));
}
async function openMenu() {
  await act(async () =>
    host.querySelector<HTMLButtonElement>("[data-app-settings-trigger]")!.click(),
  );
  return document.querySelector<HTMLElement>("[data-app-settings-menu]")!;
}
function buttonByText(panel: Element, text: string): HTMLButtonElement {
  return Array.from(panel.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent?.trim() === text,
  )!;
}
/** A real mouse click: a pointerdown that names the pointer, then a click with a detail count. */
async function mouseClick(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }));
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
}
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  vi.clearAllMocks();
  useUIStore.setState({ chatSessions: {} });
  useModalStore.setState({ presentationAttention: {} });
});

describe("header settings menu", () => {
  it("moves a choice's selection with the arrow keys", async () => {
    await mount();
    function Fixture() {
      const [theme, setTheme] = useState<Theme>("light");
      return <AppHeader {...props} theme={theme} onThemeChange={setTheme} />;
    }
    await act(async () => root.render(<Fixture />));
    const panel = await openMenu();
    const theme = panel.querySelector<HTMLElement>('[data-appearance-choice="theme"]')!;
    const radios = [...theme.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.map((radio) => radio.tabIndex)).toEqual([0, -1, -1]);
    await act(async () => {
      radios[0].focus();
      radios[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(radios[1].getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(radios[1]);
    await act(async () => {
      radios[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(radios[2].getAttribute("aria-checked")).toBe("true");
    expect(document.querySelector("[data-app-settings-menu]")).toBe(panel);
  });

  it("opens the menu on a mouse click instead of jumping into settings", async () => {
    const onOpenSettings = vi.fn();
    await mount({ onOpenSettings });
    const trigger = host.querySelector<HTMLButtonElement>("[data-app-settings-trigger]")!;
    await mouseClick(trigger);
    expect(onOpenSettings).not.toHaveBeenCalled();
    const panel = document.querySelector<HTMLElement>("[data-app-settings-menu]")!;
    expect(panel).not.toBeNull();
    await act(async () => buttonByText(panel, "allSettings").click());
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });
});

it("keeps the title readable without exposing editing when unavailable", async () => {
  await mount();
  expect(host.querySelector('[aria-label="editGroup"]')).not.toBeNull();
  for (const unavailable of [
    { webReadOnly: true },
    { selectedGroupId: "" },
    { onOpenGroupEdit: undefined },
  ]) {
    await act(async () => root.render(<AppHeader {...props} {...unavailable} />));
    expect(host.querySelector('[aria-label="editGroup"]')).toBeNull();
    expect(host.querySelector("h1")?.textContent).toBeTruthy();
    expect(host.querySelector("h1 button")).toBeNull();
  }
});

it("turns the status badge into the Group run menu", async () => {
  const onControlGroup = vi.fn();
  await mount({
    groupDoc: { group_id: "group-1", state: "active" },
    selectedGroupRunning: true,
    onControlGroup,
  });
  const trigger = host.querySelector<HTMLButtonElement>("[data-group-run-controls]")!;
  expect(trigger.textContent).toContain("statusRunning");
  await act(async () => trigger.click());
  const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
  const labels = Array.from(menu.querySelectorAll('[role="menuitem"]')).map((item) =>
    item.textContent?.trim(),
  );
  expect(labels).toEqual(["pauseDelivery", "stopAllAgents"]);
  await act(async () => menu.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
  expect(onControlGroup).toHaveBeenCalledWith("group-1", "pause");
});
