// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

// The reduced-motion listener registers at import, so each case loads a fresh module.
async function loadModule() {
  vi.resetModules();
  return import("./uiStyle");
}

beforeEach(() => {
  window.localStorage.clear();
  const root = document.documentElement;
  delete root.dataset.uiStyle;
  delete root.dataset.lcdMotion;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("appearance preferences", () => {
  it("always applies Preview regardless of legacy stored style or motion keys", async () => {
    window.localStorage.setItem("cccc-ui-style-v2", "lcd");
    window.localStorage.setItem("cccc-ui-lcd-motion", "off");
    const mod = await loadModule();
    mod.applyUiStylePrefs();
    expect(document.documentElement.dataset.uiStyle).toBe("preview");
    expect(document.documentElement.dataset.lcdMotion).toBe("on");
  });

  it("stills motion only while the system asks for reduced motion", async () => {
    let reduce = false;
    let notify: (() => void) | undefined;
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          media: query,
          get matches() {
            return reduce;
          },
          addEventListener: (_type: string, listener: () => void) => {
            notify = listener;
          },
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    const mod = await loadModule();
    const root = document.documentElement;

    mod.applyUiStylePrefs();
    expect(root.dataset.lcdMotion).toBe("on");
    reduce = true;
    notify?.();
    expect(root.dataset.lcdMotion).toBe("off");
    reduce = false;
    notify?.();
    expect(root.dataset.lcdMotion).toBe("on");
  });
});
