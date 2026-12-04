import { describe, expect, it } from "vite-plus/test";
import { daemonVersionDifference } from "./daemonVersion";

describe("daemonVersionDifference", () => {
  it("treats absent or malformed versions as unknown, and matching versions as equal", () => {
    for (const value of [
      null,
      {},
      { version: "0.4.45" },
      { version: "0.4.45", daemon: null },
      { version: "0.4.45", daemon: [] },
      { version: "0.4.45", daemon: { version: "" } },
      { version: "0.4.45", daemon: { version: 444 } },
      { version: "0.4.45", daemon: { version: "unknown" } },
      { version: "0.4.45", daemon: { version: "0.4.45\nnotification" } },
      { version: "0.4.45", daemon: { version: "0.4.45" } },
    ]) {
      expect(daemonVersionDifference(value)).toBeNull();
    }
  });
});
