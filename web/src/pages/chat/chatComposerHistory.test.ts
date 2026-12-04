import { describe, expect, it } from "vite-plus/test";

import type { LedgerEvent } from "../../types";
import {
  buildComposerHistoryEntries,
  moveComposerHistory,
  startComposerHistory,
} from "./chatComposerHistory";

function message(
  text: unknown,
  options: {
    by?: string;
    kind?: string;
    optimistic?: boolean;
    srcGroupId?: string;
    streaming?: boolean;
  } = {},
): LedgerEvent {
  return {
    id: `ev_${String(text)}`,
    ts: "2026-07-17T00:00:00Z",
    kind: options.kind || "chat.message",
    group_id: "g_local",
    by: options.by || "user",
    _streaming: options.streaming,
    data: { text, _optimistic: options.optimistic, src_group_id: options.srcGroupId },
  } as LedgerEvent;
}

describe("composer message history entries", () => {
  it("keeps canonical local user text in ledger order", () => {
    expect(
      buildComposerHistoryEntries([
        message("first"),
        message("agent reply", { by: "peer1" }),
        message("pending", { optimistic: true }),
        message("projected from another group", { srcGroupId: "g_source" }),
        message("streaming", { streaming: true }),
        message("not chat", { kind: "system.notify" }),
        message("  \n"),
        message("second\nline"),
      ]),
    ).toEqual(["first", "second\nline"]);
  });
});

describe("composer message history navigation", () => {
  it("moves newer and restores the original draft after the newest entry", () => {
    const started = startComposerHistory(["first", "second"], "g_local", "original draft")!;
    const first = moveComposerHistory(started, "older");
    const second = moveComposerHistory(first.session!, "newer");
    expect(second.text).toBe("second");
    expect(second.session).not.toBeNull();

    const restored = moveComposerHistory(second.session!, "newer");
    expect(restored).toEqual({ session: null, text: "original draft" });
  });

  it("does not start without history entries", () => {
    expect(startComposerHistory([], "g_local", "draft")).toBeNull();
  });
});
