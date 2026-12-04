import { describe, expect, it } from "vite-plus/test";

import type { LedgerEvent } from "../types";
import { getReplyQuoteText } from "./virtualMessageListHelpers";
import { buildGroupBridgeDisplayNameMap } from "./virtualMessageListGroupBridge";

describe("buildGroupBridgeDisplayNameMap", () => {
  it("ignores non-chat events and group_bridge messages without a source name", () => {
    const messages: LedgerEvent[] = [
      { kind: "mail.read", by: "group_bridge:peer_read", data: { source_user_name: "Read Group" } },
      { kind: "chat.message", by: "group_bridge:peer_without_name", data: { text: "hello" } },
    ];

    expect(buildGroupBridgeDisplayNameMap(messages).size).toBe(0);
  });
});

describe("reply quote restoration", () => {
  it("uses the persisted quote snapshot when available", () => {
    const message: LedgerEvent = {
      kind: "chat.message",
      data: { reply_to: "target", quote_text: "persisted quote" },
    };
    expect(getReplyQuoteText(message, new Map([["target", "target text"]]))).toBe(
      "persisted quote",
    );
  });

  it("restores legacy reply text from the loaded target event", () => {
    const message: LedgerEvent = { kind: "chat.message", data: { reply_to: "target" } };
    expect(getReplyQuoteText(message, new Map([["target", "target text"]]))).toBe("target text");
  });
});
