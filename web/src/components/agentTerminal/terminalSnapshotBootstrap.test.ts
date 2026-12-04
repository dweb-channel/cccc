import { describe, expect, it } from "vite-plus/test";

import { planTerminalAttach, prepareTerminalForSnapshot } from "./terminalSnapshotBootstrap";

describe("terminal snapshot bootstrap", () => {
  it("resizes to the snapshot grid before resetting the parser", () => {
    const calls: string[] = [];
    const terminal = {
      cols: 80,
      rows: 24,
      resize: (cols: number, rows: number) => calls.push(`resize:${cols}x${rows}`),
      reset: () => calls.push("reset"),
    };

    expect(
      prepareTerminalForSnapshot(terminal, { bytes: 120, cursor: 900, cols: 100, rows: 30 }),
    ).toBe(true);
    expect(calls).toEqual(["resize:100x30", "reset"]);
  });

  it("rejects invalid or incomplete snapshot dimensions", () => {
    expect(
      planTerminalAttach(
        {
          replay_cursor: 900,
          replay_end_cursor: 900,
          initial_output: { kind: "snapshot", bytes: 120, cursor: 900, cols: 0, rows: 30 },
        },
        null,
      ),
    ).toBeNull();
    expect(
      planTerminalAttach(
        {
          replay_cursor: 900,
          replay_end_cursor: 900,
          initial_output: { kind: "snapshot", bytes: 120, cursor: 900, cols: 100 },
        },
        null,
      ),
    ).toBeNull();
  });
});
