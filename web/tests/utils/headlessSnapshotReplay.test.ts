import { describe, expect, it } from "vite-plus/test";

import type { HeadlessStreamEvent } from "../../src/types";
import { replayHeadlessSnapshotEvents } from "../../src/utils/headlessSnapshotReplay";

describe("replayHeadlessSnapshotEvents", () => {
  it("skips malformed entries without dropping valid replay events", () => {
    const seen: string[] = [];
    const events = [
      { actor_id: "", type: "headless.turn.started", ts: "2026-04-08T10:00:00Z", data: {} },
      { actor_id: "coder", type: "", ts: "2026-04-08T10:00:01Z", data: {} },
      {
        actor_id: "coder",
        type: "headless.activity.updated",
        ts: "2026-04-08T10:00:02Z",
        data: { activity_id: "act-1", summary: "Inspect more" },
      },
    ] as HeadlessStreamEvent[];

    replayHeadlessSnapshotEvents(events, (event) => {
      seen.push(String(event.type || ""));
    });

    expect(seen).toEqual(["headless.activity.updated"]);
  });
});
