import { describe, expect, it } from "vite-plus/test";
import { getActorRefreshMode } from "../../src/utils/ledgerEventHandlers";

describe("ledgerEventHandlers actor refresh mode", () => {
  it("reloads members when the Foreman changes", () => {
    expect(
      getActorRefreshMode({ kind: "group.foreman_change", data: { from: "peer1", to: "peer2" } }),
    ).toBe("readonly");
  });
});
