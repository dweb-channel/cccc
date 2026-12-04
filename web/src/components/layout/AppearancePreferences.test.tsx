// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { TextScale, Theme } from "../../types";
import { AppSettingsMenu } from "./AppSettingsMenu";
import { MobileMenuSheet } from "./MobileMenuSheet";
import { useUIStore } from "../../stores/useUIStore";

const { changeLanguage } = vi.hoisted(() => ({ changeLanguage: vi.fn() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", resolvedLanguage: "en", changeLanguage },
  }),
}));
const pause = () => new Promise((resolve) => setTimeout(resolve, 30));
const noop = () => undefined;

describe("appearance choices inside their real hosts", () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onTheme = vi.fn();
  const onScale = vi.fn();
  const onClose = vi.fn();
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    useUIStore.setState({ showPendingPrompts: true });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await pause();
    });
    container.remove();
    useUIStore.setState({ showPendingPrompts: true });
    localStorage.removeItem("cccc-pending-prompts");
  });
  async function renderHost(host: "desktop" | "sheet", initialTheme: Theme) {
    function Host() {
      const [theme, setTheme] = useState(initialTheme);
      const [textScale, setScale] = useState<TextScale>(100);
      const appearance = {
        theme,
        textScale,
        onThemeChange: (next: Theme) => {
          onTheme(next);
          setTheme(next);
        },
        onTextScaleChange: (next: TextScale) => {
          onScale(next);
          setScale(next);
        },
      };
      return host === "desktop" ? (
        <AppSettingsMenu
          {...appearance}
          canAccessAccount
          canOpenSettings
          onOpenAccount={noop}
          onOpenSettings={noop}
        />
      ) : (
        <MobileMenuSheet
          {...appearance}
          isOpen
          onClose={onClose}
          selectedGroupId=""
          groupDoc={null}
          selectedGroupRunning={false}
          onOpenSearch={noop}
          onOpenContext={noop}
          onOpenSettings={noop}
          canAccessAccount
          onOpenAccount={noop}
        />
      );
    }
    await act(async () => {
      root.render(<Host />);
      await pause();
    });
    if (host === "desktop")
      await click(document.querySelector<HTMLButtonElement>("[data-app-settings-trigger]")!);
  }
  async function click(element: HTMLElement) {
    await act(async () => {
      element.click();
      await pause();
    });
  }
  function outerOpen(host: string) {
    return host === "desktop"
      ? !!document.querySelector("[data-app-settings-menu]")
      : !!document.querySelector(".mobile-menu-panel");
  }
  for (const host of ["desktop", "sheet"] as const) {
    for (const theme of ["light", "dark"] as const) {
      it(`${host}/${theme}: exposes and applies every appearance choice without closing its host`, async () => {
        await renderHost(host, theme);
        const preferences = document.querySelector<HTMLElement>("[data-appearance-preferences]")!;
        const more = preferences.querySelector<HTMLButtonElement>("[data-appearance-more]")!;
        const folded = document.getElementById(more.getAttribute("aria-controls")!)!;
        const names = (element: ParentNode) =>
          [...element.querySelectorAll<HTMLElement>("[data-appearance-choice]")].map(
            (choice) => choice.dataset.appearanceChoice,
          );
        expect(more.getAttribute("aria-expanded")).toBe("false");
        expect(folded.hidden).toBe(true);
        expect(names(folded)).toEqual(["textScale"]);
        expect(names(preferences).filter((name) => !names(folded).includes(name))).toEqual([
          "theme",
          "language",
        ]);
        const language = preferences.querySelector('[data-appearance-choice="language"]')!;
        expect(
          language.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        for (const retired of ["style", "lcdBody", "lcdWidth", "lcdMotion", "pendingPrompts"]) {
          expect(
            preferences.querySelector(`[data-appearance-choice="${retired}"]`),
            retired,
          ).toBeNull();
        }
        await click(more);
        expect(more.getAttribute("aria-expanded")).toBe("true");
        expect(folded.hidden).toBe(false);
        expect(outerOpen(host)).toBe(true);

        const choices = [
          {
            name: "textScale",
            options: ["70%", "90%", "100%", "125%"],
            initial: "100%",
            pick: "125%",
            value: 125,
            change: onScale,
          },
          {
            name: "language",
            options: ["中文", "English", "日本語"],
            initial: "English",
            pick: "日本語",
            value: "ja",
            change: changeLanguage,
          },
          {
            name: "theme",
            options: ["themeLight", "themeDark", "themeSystem"],
            initial: theme === "dark" ? "themeDark" : "themeLight",
            pick: "themeSystem",
            value: "system",
            change: onTheme,
          },
        ] as const;
        for (const choice of choices) {
          const group = document.querySelector<HTMLElement>(
            `[data-appearance-preferences] [data-appearance-choice="${choice.name}"]`,
          )!;
          expect(group.getAttribute("role"), choice.name).toBe("radiogroup");
          const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
          expect(
            radios.map((radio) => radio.textContent),
            choice.name,
          ).toEqual(choice.options);
          expect(
            radios
              .filter((radio) => radio.getAttribute("aria-checked") === "true")
              .map((radio) => radio.textContent),
            choice.name,
          ).toEqual([choice.initial]);
          await click(radios.find((radio) => radio.textContent === choice.pick)!);
          expect(choice.change, choice.name).toHaveBeenCalledWith(choice.value);
          expect(outerOpen(host), choice.name).toBe(true);
          expect(onClose, choice.name).not.toHaveBeenCalled();
        }
      });
    }
  }
});
