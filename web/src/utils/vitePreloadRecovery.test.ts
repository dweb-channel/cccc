import { describe, expect, it, vi } from "vite-plus/test";

import { claimVitePreloadReload, recoverDynamicImportError } from "./vitePreloadRecovery";

describe("claimVitePreloadReload", () => {
  it("does not reload when session storage cannot persist the cooldown", () => {
    const storage = {
      getItem: () => {
        throw new Error("storage disabled");
      },
    } as unknown as Storage;

    expect(claimVitePreloadReload(storage, 1_000)).toBe(false);
  });
});

describe("recoverDynamicImportError", () => {
  it("hands a stale dynamic import to the reload, which decides when to reload", () => {
    const reload = vi.fn();
    const error = new TypeError("Failed to fetch dynamically imported module: /ui/chunk.js");

    expect(recoverDynamicImportError(error, reload)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("leaves unrelated component errors untouched", () => {
    const reload = vi.fn();

    expect(
      recoverDynamicImportError(new TypeError("Cannot read properties of undefined"), reload),
    ).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
