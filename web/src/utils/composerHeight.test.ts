import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { clampComposerHeight, loadComposerHeight, saveComposerHeight } from "./composerHeight";

afterEach(() => vi.unstubAllGlobals());
describe("composer height limits", () => {
  it("clamps invalid and out-of-range preferences", () => {
    expect(clampComposerHeight(NaN, 300)).toBe(64);
    expect(clampComposerHeight(10, 300)).toBe(64);
    expect(clampComposerHeight(999, 300)).toBe(300);
    expect(clampComposerHeight(201.6, 300)).toBe(202);
    expect(clampComposerHeight(200, 20)).toBe(64);
  });
  it("survives storage read and write failures", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw Error("blocked");
      },
      setItem: () => {
        throw Error("blocked");
      },
    });
    expect(loadComposerHeight()).toBeNull();
    expect(() => saveComposerHeight(300)).not.toThrow();
    expect(() => saveComposerHeight(null)).not.toThrow();
  });
  it("distinguishes automatic height from a saved manual minimum and restores defaults without a new setting", () => {
    let stored: string | null = null;
    vi.stubGlobal("localStorage", {
      getItem: () => stored,
      setItem: (_key: string, value: string) => {
        stored = value;
      },
      removeItem: () => {
        stored = null;
      },
    });
    expect(loadComposerHeight()).toBeNull();
    saveComposerHeight(64);
    expect(loadComposerHeight()).toBe(64);
    saveComposerHeight(264);
    expect(loadComposerHeight()).toBe(264);
    saveComposerHeight(null);
    expect(loadComposerHeight()).toBeNull();
    stored = "invalid";
    expect(loadComposerHeight()).toBeNull();
  });
});
