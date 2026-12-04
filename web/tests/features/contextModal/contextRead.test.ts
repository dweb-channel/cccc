import { describe, expect, it, vi } from "vite-plus/test";
import {
  openContextModalData,
  reloadContextModalData,
  syncContextModalData,
  type ContextModalFetch,
} from "../../../src/features/contextModal/contextRead";

describe("contextRead", () => {
  it("routes overview reads with freshness only for explicit reloads", async () => {
    for (const [read, fresh] of [
      [openContextModalData, undefined],
      [syncContextModalData, undefined],
      [reloadContextModalData, true],
    ] as const) {
      const fetchContext = vi.fn<ContextModalFetch>().mockResolvedValue(undefined);
      await read(fetchContext, "g-1");
      expect(fetchContext, read.name).toHaveBeenCalledWith("g-1", { detail: "overview", fresh });
    }
  });

  it("skips empty group ids", async () => {
    const fetchContext = vi.fn<ContextModalFetch>().mockResolvedValue(undefined);

    await openContextModalData(fetchContext, "");
    await syncContextModalData(fetchContext, "   ");
    await reloadContextModalData(fetchContext, "");

    expect(fetchContext).not.toHaveBeenCalled();
  });
});
