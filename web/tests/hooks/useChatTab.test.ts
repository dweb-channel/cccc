import { describe, expect, it, vi } from "vite-plus/test";

const { localStorageMock } = vi.hoisted(() => {
  function makeStorage() {
    const data = new Map<string, string>();
    return {
      getItem: vi.fn((key: string) => data.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        data.set(key, String(value));
      }),
      removeItem: vi.fn((key: string) => {
        data.delete(key);
      }),
      clear: vi.fn(() => {
        data.clear();
      }),
    };
  }

  const storage = makeStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", { setTimeout, clearTimeout, localStorage: storage });
  return { localStorageMock: storage };
});

import {
  buildReplyAnchorTsMap,
  collapseActorStreamingPlaceholders,
  dedupeStreamingEvents,
  mergeVisibleChatMessages,
  parseComposerRecipientTokens,
  shouldShowInConversation,
  sortChatMessages,
  toVisibleConversationEvent,
} from "../../src/hooks/useChatTab";

import { supportsChatStreamingPlaceholder } from "../../src/utils/chatSend";

import type { LedgerEvent } from "../../src/types";

void localStorageMock;

function makeStreamingEvent({
  id,
  by = "claude-1",
  streamId,
  pendingEventId,
  text = "",
  pendingPlaceholder = false,
}: {
  id: string;
  by?: string;
  streamId: string;
  pendingEventId?: string;
  text?: string;
  pendingPlaceholder?: boolean;
}): LedgerEvent {
  return {
    id,
    kind: "chat.message",
    by,
    _streaming: true,
    data: {
      text,
      to: ["user"],
      stream_id: streamId,
      pending_event_id: pendingEventId,
      pending_placeholder: pendingPlaceholder,
      activities: pendingPlaceholder
        ? [{ id: `queued:${id}`, kind: "queued", status: "started", summary: "queued" }]
        : [],
    },
  };
}

describe("dedupeStreamingEvents", () => {
  it("shows hidden slash skill dispatch events as the original slash command", () => {
    const event = {
      id: "slashskill-1",
      kind: "chat.message",
      by: "user",
      data: {
        text: "[CCCC] INTERNAL CONTROL",
        to: ["architect"],
        refs: [
          {
            kind: "text",
            title: "slash_skill_dispatch",
            hidden: true,
            control_kind: "slash_skill_dispatch",
            command: "/using-superpowers",
            capability_id: "skill:agent_self_proposed:using-superpowers",
            task_text: "开始执行",
          },
        ],
      },
    } as LedgerEvent;

    expect(shouldShowInConversation(event)).toBe(true);
    const visible = toVisibleConversationEvent(event);
    expect((visible.data as { text?: string }).text).toBe("/using-superpowers 开始执行");
    expect((visible.data as { refs?: unknown[] }).refs).toEqual([]);
  });

  it("collapses duplicate pending placeholders for the same pending event", () => {
    const events = dedupeStreamingEvents([
      makeStreamingEvent({
        id: "pending:evt-1:claude-1:a",
        streamId: "pending:evt-1:claude-1:a",
        pendingEventId: "evt-1",
        pendingPlaceholder: true,
      }),
      makeStreamingEvent({
        id: "pending:evt-1:claude-1:b",
        streamId: "pending:evt-1:claude-1:b",
        pendingEventId: "evt-1",
        pendingPlaceholder: true,
      }),
    ]);

    expect(events).toHaveLength(1);
    const eventData = events[0]?.data as { pending_event_id?: string } | undefined;
    expect(String(eventData?.pending_event_id || "")).toBe("evt-1");
  });

  it("keeps explicit commentary streams separate even if their ids still look pending-like", () => {
    const events = dedupeStreamingEvents([
      makeStreamingEvent({
        id: "pending:evt-2:claude-1",
        streamId: "pending:evt-2:claude-1",
        pendingEventId: "evt-2",
        pendingPlaceholder: true,
      }),
      {
        id: "stream:commentary-2",
        kind: "chat.message",
        by: "claude-1",
        _streaming: true,
        data: {
          text: "先同步一下排查路径",
          to: ["user"],
          stream_id: "pending:evt-2:claude-1:commentary",
          pending_event_id: "evt-2",
          pending_placeholder: false,
          stream_phase: "commentary",
          activities: [],
        },
      },
    ]);

    expect(events).toHaveLength(2);
    expect(events.map((event) => String(event.id || ""))).toEqual([
      "pending:evt-2:claude-1",
      "stream:commentary-2",
    ]);
  });
});

describe("parseComposerRecipientTokens", () => {
  it("deduplicates recipient tokens from the same composer snapshot", () => {
    expect(
      parseComposerRecipientTokens(
        "@foreman, @, peer-1, peer-1, missing",
        new Set(["@foreman", "peer-1"]),
      ),
    ).toEqual(["@foreman", "peer-1"]);
  });
});

describe("collapseActorStreamingPlaceholders", () => {
  it("keeps a new local queued placeholder when the actor only has rich streaming from an older reply slot", () => {
    const events = collapseActorStreamingPlaceholders([
      makeStreamingEvent({
        id: "stream:old-final",
        streamId: "old-final",
        pendingEventId: "evt-0",
        text: "上一轮已经有正文",
      }),
      {
        id: "stream:queued-local",
        kind: "chat.message",
        by: "claude-1",
        _streaming: true,
        data: {
          text: "",
          to: ["user"],
          stream_id: "local:msg-2:claude-1",
          pending_placeholder: true,
          activities: [{ id: "queued:2", kind: "queued", status: "started", summary: "queued" }],
        },
      },
    ]);

    expect(events).toHaveLength(2);
    expect(events.map((event) => String(event.id || ""))).toContain("stream:queued-local");
  });

  it("drops empty same-slot stream variants once real streaming text exists", () => {
    const events = collapseActorStreamingPlaceholders([
      makeStreamingEvent({
        id: "stream:commentary-1",
        streamId: "commentary-1",
        pendingEventId: "evt-1",
        text: "我先继续查前端合并链路",
      }),
      makeStreamingEvent({
        id: "stream:final-empty-1",
        streamId: "final-empty-1",
        pendingEventId: "evt-1",
        text: "",
      }),
    ]);

    expect(events).toHaveLength(1);
    expect(String(events[0]?.id || "")).toBe("stream:commentary-1");
  });
});

describe("sortChatMessages", () => {
  it("anchors assistant placeholders after the user message they are replying to", () => {
    const pendingUserMessage: LedgerEvent = {
      id: "local-user-1",
      ts: "2026-04-08T06:04:10.000Z",
      kind: "chat.message",
      by: "user",
      data: {
        text: "为什么当前点击启动，但是前端ui没变？",
        to: ["@foreman"],
        client_id: "local-user-1",
        _optimistic: true,
      },
    };
    const assistantPlaceholder: LedgerEvent = {
      id: "stream:queued-1",
      ts: "2026-04-08T06:04:09.000Z",
      kind: "chat.message",
      by: "requirements-expert",
      _streaming: true,
      data: {
        text: "",
        to: ["user"],
        stream_id: "local:local-user-1:requirements-expert",
        pending_event_id: "local-user-1",
        pending_placeholder: true,
        activities: [{ id: "queued:1", kind: "queued", status: "started", summary: "queued" }],
      },
    };

    const ordered = sortChatMessages(
      [assistantPlaceholder, pendingUserMessage],
      buildReplyAnchorTsMap([pendingUserMessage], [assistantPlaceholder]),
    );

    expect(ordered.map((event) => String(event.id || ""))).toEqual([
      "local-user-1",
      "stream:queued-1",
    ]);
  });
});

describe("mergeLiveChatMessageEvents", () => {
  it("drops streaming commentary once canonical message with the same stream id has renderable content", () => {
    const merged = mergeVisibleChatMessages(
      [
        {
          id: "evt-final",
          ts: "2026-04-04T15:29:03.000Z",
          kind: "chat.message",
          by: "claude-1",
          data: {
            text: "已经定位到问题",
            reply_to: "user-msg-1",
            stream_id: "stream-commentary",
            to: ["user"],
          },
        },
      ],
      [
        {
          id: "stream:commentary",
          ts: "2026-04-04T15:29:00.000Z",
          kind: "chat.message",
          by: "claude-1",
          _streaming: true,
          data: {
            text: "我先检查 commentary 合并",
            pending_event_id: "user-msg-1",
            stream_id: "stream-commentary",
            to: ["user"],
          },
        },
      ],
      [],
      { map: new Map(), next: 0 },
    );

    expect(merged).toHaveLength(1);
    expect(String(merged[0]?.id || "")).toBe("evt-final");
    expect(String((merged[0]?.data as { text?: unknown })?.text || "")).toBe("已经定位到问题");
  });

  it("keeps pending and real streaming variants in one logical slot", () => {
    const merged = mergeVisibleChatMessages(
      [],
      [
        {
          id: "stream:local",
          ts: "2026-04-04T15:29:00.000Z",
          kind: "chat.message",
          by: "claude-1",
          _streaming: true,
          data: {
            text: "",
            pending_event_id: "user-msg-1",
            stream_id: "pending:user-msg-1:claude-1",
            pending_placeholder: true,
            to: ["user"],
            activities: [{ id: "queued:1", kind: "queued", status: "started", summary: "queued" }],
          },
        },
        {
          id: "stream:real",
          ts: "2026-04-04T15:29:01.000Z",
          kind: "chat.message",
          by: "claude-1",
          _streaming: true,
          data: {
            text: "开始输出",
            pending_event_id: "user-msg-1",
            stream_id: "stream-final-1",
            pending_placeholder: false,
            to: ["user"],
          },
        },
      ],
      [],
      { map: new Map(), next: 0 },
    );

    expect(merged).toHaveLength(1);
    expect(String(merged[0]?.id || "")).toBe("stream:real");
  });

  it("keeps the streaming placeholder instead of replacing it with an empty canonical reply", () => {
    const merged = mergeVisibleChatMessages(
      [
        {
          id: "evt-empty",
          ts: "2026-04-04T15:29:01.000Z",
          kind: "chat.message",
          by: "claude-1",
          data: { text: "", reply_to: "user-msg-1", to: ["user"] },
        },
      ],
      [
        {
          id: "stream:queued-local",
          ts: "2026-04-04T15:29:00.000Z",
          kind: "chat.message",
          by: "claude-1",
          _streaming: true,
          data: {
            text: "",
            pending_event_id: "user-msg-1",
            stream_id: "local:msg-1:claude-1",
            pending_placeholder: true,
            to: ["user"],
            activities: [{ id: "queued:1", kind: "queued", status: "started", summary: "queued" }],
          },
        },
      ],
      [],
      { map: new Map(), next: 0 },
    );

    expect(merged).toHaveLength(1);
    expect(String(merged[0]?.id || "")).toBe("stream:queued-local");
  });
});

describe("mergeVisibleChatMessages", () => {
  it("keeps an optimistic user reply visible while the matching canonical event is still empty", () => {
    const localId = "local-user-reply-1";
    const merged = mergeVisibleChatMessages(
      [
        {
          id: "evt-empty-user",
          ts: "2026-04-04T16:40:02.000Z",
          kind: "chat.message",
          by: "user",
          data: { text: "", client_id: localId, reply_to: "agent-msg-1", to: ["@assistant"] },
        },
      ],
      [],
      [
        {
          id: localId,
          ts: "2026-04-04T16:40:01.000Z",
          kind: "chat.message",
          by: "user",
          data: {
            text: "这是 optimistic reply",
            client_id: localId,
            reply_to: "agent-msg-1",
            to: ["@assistant"],
            _optimistic: true,
          },
        },
      ],
      { map: new Map(), next: 0 },
    );

    expect(merged).toHaveLength(1);
    expect(String(merged[0]?.id || "")).toBe(localId);
    expect(String((merged[0]?.data as { text?: unknown })?.text || "")).toBe(
      "这是 optimistic reply",
    );
  });

  it("replaces the optimistic user reply once the canonical event has renderable content", () => {
    const localId = "local-user-reply-2";
    const merged = mergeVisibleChatMessages(
      [
        {
          id: "evt-user-final",
          ts: "2026-04-04T16:41:02.000Z",
          kind: "chat.message",
          by: "user",
          data: {
            text: "这是最终 canonical reply",
            client_id: localId,
            reply_to: "agent-msg-1",
            to: ["@assistant"],
          },
        },
      ],
      [],
      [
        {
          id: localId,
          ts: "2026-04-04T16:41:01.000Z",
          kind: "chat.message",
          by: "user",
          data: {
            text: "这是 optimistic reply",
            client_id: localId,
            reply_to: "agent-msg-1",
            to: ["@assistant"],
            _optimistic: true,
          },
        },
      ],
      { map: new Map(), next: 0 },
    );

    expect(merged).toHaveLength(1);
    expect(String(merged[0]?.id || "")).toBe("evt-user-final");
    expect(String((merged[0]?.data as { text?: unknown })?.text || "")).toBe(
      "这是最终 canonical reply",
    );
  });

  it("keeps a non-queued activity bubble visible after the canonical reply for the same slot arrives", () => {
    const merged = mergeVisibleChatMessages(
      [
        {
          id: "evt-final",
          ts: "2026-04-04T16:43:02.000Z",
          kind: "chat.message",
          by: "project-director",
          data: {
            text: "这是最终 canonical reply",
            reply_to: "user-msg-1",
            stream_id: "stream-reply-1",
            to: ["user"],
          },
        },
      ],
      [
        {
          id: "pending:user-msg-1:project-director",
          ts: "2026-04-04T16:43:01.500Z",
          kind: "chat.message",
          by: "project-director",
          _streaming: true,
          data: {
            text: "",
            pending_event_id: "user-msg-1",
            stream_id: "pending:user-msg-1:project-director",
            pending_placeholder: true,
            to: ["user"],
            activities: [
              { id: "cmd-1", kind: "command", status: "started", summary: "rg -n activity" },
            ],
          },
        },
      ],
      [],
      { map: new Map(), next: 0 },
    );

    expect(merged).toHaveLength(2);
    expect(merged.map((event) => String(event.id || ""))).toEqual([
      "pending:user-msg-1:project-director",
      "evt-final",
    ]);
  });
});

describe("supportsChatStreamingPlaceholder", () => {
  it("accepts known runtimes and rejects custom or missing runtimes", () => {
    for (const [runtime, runner, runner_effective, expected] of [
      ["codex", "pty", "headless", true],
      ["codex", "pty", "pty", true],
      ["claude", "headless", "headless", true],
      ["custom", "pty", "pty", false],
      ["", "pty", "pty", false],
    ] as const) {
      expect(
        supportsChatStreamingPlaceholder({ runtime, runner, runner_effective }),
        `${runtime}/${runner_effective}`,
      ).toBe(expected);
    }
  });
});
