import { describe, expect, it } from "vite-plus/test";

import {
  getAutoFollowTrigger,
  getStableMessageKey,
  shouldAutoScrollToBottom,
  shouldDetachChatFollowOnScroll,
  shouldRunScheduledBottomScroll,
  wasAtBottomBeforeContentChange,
} from "../../src/components/virtualMessageListHelpers";
import type { LedgerEvent } from "../../src/types";

describe("getStableMessageKey", () => {
  it("keeps a reply-slot key stable once a pending event id is known", () => {
    const base: LedgerEvent = {
      id: "local:msg-1:coder",
      kind: "chat.message",
      by: "coder",
      _streaming: true,
      data: { text: "", to: ["user"], stream_id: "local:msg-1:coder" },
    };

    const promoted: LedgerEvent = {
      ...base,
      data: {
        ...base.data,
        stream_id: "pending:evt-1:coder",
        pending_event_id: "evt-1",
        pending_placeholder: true,
      },
    };

    const liveStream: LedgerEvent = {
      ...promoted,
      data: {
        ...promoted.data,
        stream_id: "stream-final-1",
        pending_placeholder: false,
        text: "正在输出",
      },
    };

    const completed: LedgerEvent = {
      ...liveStream,
      _streaming: false,
      data: { ...liveStream.data, text: "最终回复" },
    };

    expect(getStableMessageKey(base, 0)).toBe("message-event:local:msg-1:coder");
    expect(getStableMessageKey(promoted, 0)).toBe("message-event:local:msg-1:coder");
    expect(getStableMessageKey(liveStream, 0)).toBe("message-event:local:msg-1:coder");
    expect(getStableMessageKey(completed, 0)).toBe("message-event:local:msg-1:coder");
  });

  it("keeps placeholder-like same-slot messages on the pending key", () => {
    const placeholder: LedgerEvent = {
      id: "evt-placeholder",
      kind: "chat.message",
      by: "coder",
      data: {
        text: "",
        to: ["user"],
        stream_id: "pending:evt-user-1:coder",
        pending_event_id: "evt-user-1",
        pending_placeholder: true,
      },
    };

    expect(getStableMessageKey(placeholder, 0)).toBe("pending:coder:evt-user-1");
  });

  it("uses stream identity when explicit phase marks a real stream even if the id looks placeholder-like", () => {
    const commentary: LedgerEvent = {
      id: "evt-commentary",
      kind: "chat.message",
      by: "coder",
      data: {
        text: "",
        to: ["user"],
        stream_id: "pending:evt-user-2:coder:commentary",
        pending_event_id: "evt-user-2",
        pending_placeholder: false,
        stream_phase: "commentary",
      },
    };

    expect(getStableMessageKey(commentary, 0)).toBe("stream:pending:evt-user-2:coder:commentary");
  });
});

describe("getAutoFollowTrigger", () => {
  it("prefers append when a new tail item is added", () => {
    expect(
      getAutoFollowTrigger({
        previousTailSnapshot: { count: 2, tailKey: "m2" },
        nextTailSnapshot: { count: 3, tailKey: "m3" },
        previousTailMutationSnapshot: { tailKey: "m2", signature: "2|m2|assistant|t2||10|0" },
        nextTailMutationSnapshot: { tailKey: "m3", signature: "3|m3|assistant|t3||0|0" },
      }),
    ).toBe("append");
  });

  it("uses mutation when the tail item stays the same but its content changes", () => {
    expect(
      getAutoFollowTrigger({
        previousTailSnapshot: { count: 3, tailKey: "m3" },
        nextTailSnapshot: { count: 3, tailKey: "m3" },
        previousTailMutationSnapshot: { tailKey: "m3", signature: "3|m3|assistant|t3||10|0" },
        nextTailMutationSnapshot: { tailKey: "m3", signature: "3|m3|assistant|t3||40|0" },
      }),
    ).toBe("mutation");
  });

  it("returns null when neither append nor tail mutation happened", () => {
    expect(
      getAutoFollowTrigger({
        previousTailSnapshot: { count: 3, tailKey: "m3" },
        nextTailSnapshot: { count: 3, tailKey: "m3" },
        previousTailMutationSnapshot: { tailKey: "m3", signature: "3|m3|assistant|t3||40|0" },
        nextTailMutationSnapshot: { tailKey: "m3", signature: "3|m3|assistant|t3||40|0" },
      }),
    ).toBeNull();
  });
});

describe("shouldDetachChatFollowOnScroll", () => {
  it("detaches once the viewport reaches the history-load threshold", () => {
    expect(
      shouldDetachChatFollowOnScroll({
        followMode: "follow",
        previousTop: 0,
        currentTop: 60,
        atBottom: false,
        isContainerResizing: false,
        topLoadThresholdPx: 80,
      }),
    ).toBe(true);
  });
});

describe("shouldAutoScrollToBottom", () => {
  it("still allows explicit force-stick requests", () => {
    expect(
      shouldAutoScrollToBottom({
        followMode: "detached",
        isAtBottom: false,
        forceStickToBottom: true,
      }),
    ).toBe(true);
  });
});

describe("shouldRunScheduledBottomScroll", () => {
  it("drops a queued auto-scroll when the user leaves the bottom before it runs", () => {
    expect(
      shouldRunScheduledBottomScroll({
        followMode: "detached",
        isAtBottom: false,
        forceStickToBottom: false,
        explicitForce: false,
      }),
    ).toBe(false);
  });

  it("keeps explicit scroll-to-bottom actions working while detached", () => {
    expect(
      shouldRunScheduledBottomScroll({
        followMode: "detached",
        isAtBottom: false,
        forceStickToBottom: false,
        explicitForce: true,
      }),
    ).toBe(true);
  });
});

describe("wasAtBottomBeforeContentChange", () => {
  it("blocks stale follow refs when the viewport was already browsing history", () => {
    expect(
      wasAtBottomBeforeContentChange({
        previousContentSize: 1200,
        scrollTop: 360,
        clientHeight: 500,
      }),
    ).toBe(false);
  });
});
