import { describe, expect, it } from "vite-plus/test";

import { buildReplyComposerState } from "../../src/utils/chatReply";

type ReplyEvent = Parameters<typeof buildReplyComposerState>[0];
type ReplyGroupSettings = Parameters<typeof buildReplyComposerState>[3];

function typedFixture<T>(value: unknown): T {
  return value as unknown as T;
}

describe("buildReplyComposerState", () => {
  it("prefers existing quote_text over message text when building a reply target", () => {
    const state = buildReplyComposerState(
      typedFixture<ReplyEvent>({
        id: "evt-1",
        kind: "chat.message",
        by: "user",
        data: {
          text: "测试activity消息抖动",
          quote_text: "为什么activity 会出现再消失，当前抖动太严重了",
          to: ["reviewer"],
        },
      }),
      "g-demo",
      [],
      null,
    );

    expect(state?.replyTarget.text).toBe("为什么activity 会出现再消失，当前抖动太严重了");
  });

  it("does not treat the local source event id as a remote reply anchor", () => {
    const state = buildReplyComposerState(
      typedFixture<ReplyEvent>({
        id: "evt-local-source-only",
        kind: "chat.message",
        by: "user",
        data: {
          text: "发给远端 foreman 的消息",
          to: ["user"],
          dst_group_id: "g_remote",
          dst_to: ["@foreman"],
        },
      }),
      "g-local",
      [],
      typedFixture<ReplyGroupSettings>({ default_send_to: "foreman" }),
    );

    expect(state?.replyTarget?.eventId).toBe("evt-local-source-only");
    expect(state?.replyTarget?.remoteReplyToEventId).toBeUndefined();
  });
});
