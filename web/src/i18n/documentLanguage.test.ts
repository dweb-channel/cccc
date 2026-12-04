// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

let originalLanguages: PropertyDescriptor | undefined;

beforeEach(() => {
  vi.resetModules();
  // i18next is externalized by Vitest; give each import a real, fresh instance
  // rather than accumulating listeners on the shared package singleton.
  vi.doMock("i18next", async (importOriginal) => {
    const actual = await importOriginal<typeof import("i18next")>();
    return { ...actual, default: actual.default.createInstance() };
  });
  window.history.replaceState({}, "", "/ui/");
  window.localStorage.clear();
  document.documentElement.lang = "en";
  originalLanguages = Object.getOwnPropertyDescriptor(window.navigator, "languages");
});

afterEach(() => {
  vi.doUnmock("i18next");
  window.history.replaceState({}, "", "/ui/");
  window.localStorage.clear();
  document.documentElement.lang = "en";
  if (originalLanguages) {
    Object.defineProperty(window.navigator, "languages", originalLanguages);
  } else {
    delete (window.navigator as { languages?: readonly string[] }).languages;
  }
});

async function start() {
  const { default: i18n, i18nReady } = await import("./index");
  await i18nReady;
  return i18n;
}

it("uses query language over storage and normalizes a region code", async () => {
  window.localStorage.setItem("cccc-language", "en");
  window.history.replaceState({}, "", "/ui/?lang=zh-CN");
  const i18n = await start();
  expect(i18n.resolvedLanguage).toBe("zh");
  expect(document.documentElement.lang).toBe("zh");
});
