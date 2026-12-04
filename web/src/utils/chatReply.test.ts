import { describe, expect, it } from "vite-plus/test";

import { buildReplyComposerState } from "./chatReply";
import type { LedgerEvent } from "../types";

describe("buildReplyComposerState", () => {
  it("does not route historical remote replies to a same-ID local Actor", () => {
    const event: LedgerEvent = {
      id: "evt_reply",
      kind: "chat.message",
      by: "peer1",
      data: {
        text: "local actor reply",
        to: ["user"],
        reply_to: "evt_remote_copy",
        source_platform: "group_bridge_session",
        source_user_name: "Remote group",
        source_user_id: "peer_remote",
      },
    };

    const state = buildReplyComposerState(event, "g_local", [{ id: "peer1" } as never], {
      default_send_to: "foreman",
    } as never);

    expect(state).toBeNull();
  });
});

it("addresses a correction to the requester after a Chet answer in this Group", () => {
  const event: LedgerEvent = {
    id: "answer",
    kind: "chat.message",
    by: "svc:chet",
    data: { to: ["peer"], _cccc_chet_group_generation: "gen-2", _cccc_chet_on_behalf_of: "user" },
  };
  const reply = buildReplyComposerState(event, "g_local", [], undefined, "gen-2");
  expect(reply?.toText).toBe("peer");
  expect(reply?.replyTarget.toChet).toBeUndefined();
  expect(buildReplyComposerState(event, "g_local", [], undefined, "other")?.toText).toBe("");
});
