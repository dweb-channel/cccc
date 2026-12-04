// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { MessageBubble } from "./MessageBubble";
import {
  LivePendingStatusContext,
  type LivePendingStatus,
} from "../features/pendingReplies/liveStatusContext";
import {
  PendingReplyStoreContext,
  createPendingReplyStore,
  type PendingReplyStoreApi,
} from "../features/pendingReplies/store";
import { useGroupStore } from "../stores";
import { useChatOutboxStore } from "../stores/chatOutboxStore";
import { attachmentSetKey, useAttachmentPreviewStore } from "../stores/useAttachmentPreviewStore";
import { useResourcePanelStore } from "../stores/useResourcePanelStore";
import { updateObligationAtIndex } from "../stores/groupStoreCore";
import { useUIStore } from "../stores/useUIStore";
import type { Actor, GroupDoc, LedgerEvent } from "../types";
import {
  completeCanonicalOutboxReconciliation,
  reconcileCanonicalOutboxEvent,
} from "../utils/chatOutboxReconciliation";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => {
      if (key === "answerReceiptSelected") return `已选 ${values?.id}：`;
      if (key === "answerReceiptOther") return "其他：";
      if (key === "answerReceiptNote") return "备注：";
      if (values?.label) return `${key}: ${values.label}`;
      return key;
    },
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useGroupStore.setState({ groupDoc: null });
  useUIStore.setState({ showPendingPrompts: true });
  localStorage.removeItem("cccc-pending-prompts");
});

function renderStatic(
  event: LedgerEvent,
  options: {
    groupId?: string;
    displayNameMap?: Map<string, string>;
    groupLabelById?: Record<string, string>;
  } = {},
) {
  return renderToStaticMarkup(
    <MessageBubble
      event={event}
      actorById={new Map()}
      actors={[]}
      displayNameMap={options.displayNameMap ?? new Map()}
      agentState={null}
      taskById={new Map()}
      isDark={false}
      groupId={options.groupId ?? "g_local"}
      groupLabelById={options.groupLabelById ?? {}}
      onReply={() => undefined}
      onShowRecipients={() => undefined}
      onOpenSource={() => undefined}
    />,
  );
}

describe("MessageBubble row layout & author sides", () => {
  const baseEvent: LedgerEvent = {
    id: "e1",
    kind: "chat.message",
    by: "claude",
    ts: "2026-10-30T16:00:00Z",
    data: { text: "Hello", to: ["user"], message_mode: "send" },
  };

  async function renderRow(
    shown: LedgerEvent = baseEvent,
    readOnly = false,
    isHighlighted = false,
    sameSender = false,
  ) {
    await act(async () =>
      root.render(
        <MessageBubble
          event={shown}
          readOnly={readOnly}
          isHighlighted={isHighlighted}
          sameSender={sameSender}
          actorById={new Map()}
          actors={[]}
          displayNameMap={new Map()}
          agentState={null}
          taskById={new Map()}
          isDark={false}
          groupId="g1"
          groupLabelById={{}}
          onReply={() => undefined}
          onShowRecipients={() => undefined}
          onCopyLink={() => undefined}
        />,
      ),
    );
  }

  it("marks highlighted jump target and consecutive same-sender rows", async () => {
    await renderRow(baseEvent, false, true, true);
    expect(host.querySelector("[data-lcd-row]")?.matches(".lcd-row.lcd-row-highlighted")).toBe(
      true,
    );
    expect(host.querySelector(".lcd-row-content.lcd-row-highlighted")).toBeNull();
    expect(host.querySelector("[data-lcd-row]")?.hasAttribute("data-lcd-same-sender")).toBe(true);
    await renderRow();
    expect(host.querySelector("[data-lcd-row]")?.hasAttribute("data-lcd-same-sender")).toBe(false);
  });

  it("names you vs user and reader alignment in normal vs read-only exhibits", async () => {
    await renderRow();
    expect(host.querySelector(".lcd-row-route [title]")?.getAttribute("title")).toBe(
      "messageAuthorYou",
    );
    await renderRow(baseEvent, true);
    expect(host.querySelector(".lcd-row-route [title]")?.getAttribute("title")).toBe("senderUser");

    const fromUser: LedgerEvent = {
      ...baseEvent,
      by: "user",
      data: { ...baseEvent.data, to: ["claude"] },
    };
    await renderRow(fromUser);
    expect(host.querySelector("[data-lcd-row]")?.hasAttribute("data-lcd-user")).toBe(true);
    expect(host.querySelector(".lcd-row-name")?.textContent).toBe("messageAuthorYou");
    await renderRow(fromUser, true);
    expect(host.querySelector("[data-lcd-row]")?.hasAttribute("data-lcd-user")).toBe(false);
    expect(host.querySelector(".lcd-row-name")?.textContent).toBe("senderUser");
  });
});

describe("MessageBubble avatar snapshot fidelity", () => {
  async function renderBubble(shown: LedgerEvent, actor?: Actor) {
    const actorById = new Map<string, Actor>();
    const actors: Actor[] = [];
    if (actor) {
      actorById.set(actor.id, actor);
      actors.push(actor);
    }
    await act(async () =>
      root.render(
        <MessageBubble
          event={shown}
          actorById={actorById}
          actors={actors}
          displayNameMap={new Map()}
          agentState={null}
          taskById={new Map()}
          isDark={false}
          groupId="g1"
          groupLabelById={{}}
          onReply={() => undefined}
          onShowRecipients={() => undefined}
          onCopyLink={() => undefined}
        />,
      ),
    );
  }

  it("retains sender_avatar_badge and sender_avatar_path snapshots and falls back to live actor badge", async () => {
    const actorWithImage: Actor = {
      id: "fe",
      runtime: "claude",
      title: "Iron",
      avatar_asset_path:
        "state/blobs/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      avatar_url:
        "/api/v1/groups/g1/blobs/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      has_custom_avatar: true,
    };
    await renderBubble(
      {
        id: "e1",
        group_id: "g1",
        kind: "chat.message",
        by: "fe",
        ts: "2026-11-28T15:00:00Z",
        data: {
          text: "Hello",
          to: ["user"],
          message_mode: "send",
          sender_runtime: "claude",
          sender_avatar_badge: { text: "Fe", color: "amber" },
        },
      },
      actorWithImage,
    );
    expect(host.querySelector("[data-avatar-badge]")?.textContent).toBe("Fe");
    expect(host.querySelector("[data-avatar-badge]")?.getAttribute("data-avatar-badge-color")).toBe(
      "amber",
    );
    expect(host.querySelector(".lcd-row-who img")).toBeNull();

    const actorWithBadge: Actor = {
      id: "fe",
      runtime: "claude",
      title: "Iron",
      avatar_badge: { text: "Fe", color: "cobalt" },
      has_custom_avatar: true,
    };
    await renderBubble(
      {
        id: "e2",
        group_id: "g1",
        kind: "chat.message",
        by: "fe",
        ts: "2026-11-28T15:01:00Z",
        data: {
          text: "With image",
          to: ["user"],
          message_mode: "send",
          sender_runtime: "claude",
          sender_avatar_path:
            "state/blobs/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        },
      },
      actorWithBadge,
    );
    expect(host.querySelector(".lcd-row-who img")?.getAttribute("src")).toContain(
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    );
    expect(host.querySelector("[data-avatar-badge]")).toBeNull();

    await renderBubble(
      {
        id: "e3",
        group_id: "g1",
        kind: "chat.message",
        by: "fe",
        ts: "2026-11-28T15:02:00Z",
        data: {
          text: "Older default-icon message",
          to: ["user"],
          message_mode: "send",
          sender_runtime: "claude",
        },
      },
      { ...actorWithBadge, avatar_badge: { text: "Fe", color: "olive" } },
    );
    expect(host.querySelector("[data-avatar-badge]")?.getAttribute("data-avatar-badge-color")).toBe(
      "olive",
    );
  });
});

describe("MessageBubble Chet & pending prompts", () => {
  const group: GroupDoc = { group_id: "g1", generation: "generation-1" };
  const fromChet = (marker: string): LedgerEvent => ({
    id: "e1",
    kind: "chat.message",
    by: "svc:chet",
    ts: "2026-11-02T08:00:00Z",
    data: { text: "Please check the build.", to: ["user"], _cccc_chet_group_generation: marker },
  });

  async function renderChet(
    event: LedgerEvent,
    pendingStore: PendingReplyStoreApi | null,
    status?: LivePendingStatus,
  ) {
    await act(async () =>
      root.render(
        <PendingReplyStoreContext.Provider value={pendingStore}>
          <LivePendingStatusContext.Provider
            value={status && event.id ? { [event.id]: status } : null}
          >
            <MessageBubble
              event={event}
              actorById={new Map()}
              actors={[]}
              displayNameMap={new Map()}
              agentState={null}
              taskById={new Map()}
              isDark={false}
              groupId="g1"
              groupLabelById={{}}
              onReply={() => undefined}
              onShowRecipients={() => undefined}
            />
          </LivePendingStatusContext.Provider>
        </PendingReplyStoreContext.Provider>,
      ),
    );
  }

  it("verifies Chet generation proof and closes pending reply card on Chet answer", async () => {
    const store = createPendingReplyStore();
    useGroupStore.setState({ groupDoc: group });
    await renderChet(fromChet("generation-1"), store);
    expect(host.querySelector(".lcd-row-name")?.textContent).toBe("Chet");

    await renderChet(fromChet("generation-0"), store);
    expect(host.querySelector(".lcd-row-name")?.textContent).toBe("svc:chet");

    useGroupStore.setState({ groupDoc: null });
    await renderChet(fromChet("generation-1"), store);
    expect(host.querySelector(".lcd-row-name")?.textContent).toBe("svc:chet");

    useGroupStore.setState({ groupDoc: group });
    const request: LedgerEvent = {
      id: "request",
      kind: "chat.message",
      by: "peer",
      data: { message_mode: "request_reply", to: ["user"], text: "Use what directory?" },
      _user_request: { question: "none", requester: "available" },
      _obligation_status: {
        user: { reply_requested: true, replied: false, cancelled: false, delivery_state: "" },
      },
    };
    const lastStatus = {
      status: {
        user_request: request._user_request,
        obligation_status: request._obligation_status,
      },
      checking: false,
    };
    await renderChet(request, store, lastStatus);
    expect(host.querySelector("[data-pending-reply]")).not.toBeNull();

    const ordinary = fromChet("generation-1");
    const reply: LedgerEvent = {
      ...ordinary,
      data: {
        ...ordinary.data,
        reply_to: request.id,
        to: ["peer"],
        _cccc_chet_on_behalf_of: "user",
      },
    };
    const { next } = updateObligationAtIndex([request], 0, { reply });
    await renderChet(next[0], store, lastStatus);
    expect(host.querySelector("[data-pending-reply]")).toBeNull();
    expect(host.querySelector("[data-pending-reply-closed]")?.textContent).toContain(
      "pendingReply.chetAnswered",
    );
    await renderChet(reply, store, lastStatus);
    expect(host.querySelector(".lcd-row-name")?.textContent).toBe("pendingReply.chetAnswered");
  });
});

describe("MessageBubble Connect, Delegation & Answer Receipts", () => {
  it("renders outbound delegation status without leaking relay prose", () => {
    const markup = renderStatic(
      {
        id: "relay",
        kind: "chat.message",
        by: "agent-a",
        data: {
          text: [
            "你好，我是来自「g_src」的 agent-a。用户让我来联系你。",
            "",
            "<!-- cccc-delegation-protocol",
            "[cccc-delegation:v1]",
            "delegation_id: dlg_1",
            "[/cccc-delegation]",
            "-->",
          ].join("\n"),
          to: ["target"],
          dst_group_id: "g_dst",
        },
      },
      { groupId: "g_src" },
    );
    expect(markup).toContain("delegationOutboundStatus");
    expect(markup).not.toContain("用户让我来联系你");
    expect(markup).not.toContain("[cccc-delegation:v1]");
  });

  it("renders Connect received, outgoing, legacy actor ID, and cancellation states", () => {
    const opts = {
      displayNameMap: new Map([["worker", "Unrelated local worker"]]),
      groupLabelById: { g_collision: "Unrelated local Group" },
    };
    const received = renderStatic(
      {
        id: "received",
        kind: "chat.message",
        by: "connect:instance-b12345678",
        data: {
          text: "Remote answer",
          message_mode: "send",
          to: ["user"],
          source_user_name: "Remote worker",
          src_instance_id: "instance-b12345678",
          src_instance_name: "Office computer",
          src_group_id: "g_collision",
          src_group_title: "Remote Group",
          src_event_id: "remote-event",
        },
      },
      opts,
    );
    expect(received).toContain("Remote worker");
    expect(received).toContain("Office computer / Remote Group");
    expect(received).toContain("instance-b12345678 / g_collision");
    expect(received).not.toContain("Unrelated local Group");
    expect(received).not.toMatch(/<button[^>]*>[^]*?relayedFrom[^]*?<\/button>/);

    const outgoing = renderStatic(
      {
        id: "outgoing",
        kind: "chat.message",
        by: "user",
        _connect_delivery: { state: "unconfirmed", error: "The target did not confirm delivery." },
        data: {
          text: "Remote question",
          message_mode: "send",
          to: ["user"],
          dst_group_id: "g_collision",
          dst_group_title: "Remote Group",
          dst_instance_id: "instance-b12345678",
          dst_instance_name: "Office computer",
          dst_to: ["worker"],
          dst_actor_titles: { worker: "Remote worker" },
        },
      },
      opts,
    );
    expect(outgoing).toContain("Remote worker");
    expect(outgoing).toContain("Office computer / Remote Group");
    expect(outgoing).toContain("connectDelivery.unconfirmed");
    expect(outgoing).toContain("The target did not confirm delivery.");
    expect(outgoing).not.toContain("Unrelated local");

    const oldReply = renderStatic(
      {
        id: "old-reply",
        kind: "chat.message",
        by: "connect:instance-b12345678",
        data: {
          text: "Handshake reply",
          to: ["user"],
          source_user_name: "",
          source_user_id: "worker",
          src_instance_id: "instance-b12345678",
          src_group_id: "g_collision",
          src_group_title: "Remote Group",
          src_event_id: "original",
        },
      },
      opts,
    );
    expect(oldReply).toContain("worker");
    expect(oldReply).not.toContain("remoteGroupFallback");
    expect(oldReply).not.toContain("Unrelated local worker");
    expect(oldReply).toContain("instance-b12345678 / g_collision");
    expect(oldReply).not.toContain("Remote Group · 12345678");

    const cancelled = renderStatic(
      {
        id: "source",
        kind: "chat.message",
        by: "user",
        data: {
          text: "question",
          dst_instance_id: "remote",
          dst_group_id: "target",
          dst_to: ["worker"],
        },
        _connect_delivery: { state: "sent" },
        _connect_cancellation: {
          state: "failed",
          error: "The target did not accept cancellation.",
        },
      },
      opts,
    );
    expect(cancelled).toContain("connectDelivery.sent");
    expect(cancelled).toContain("connectCancellation.failed");
    expect(cancelled).toContain("The target did not accept cancellation.");
  });
});

describe("MessageBubble resourcePanel", () => {
  beforeEach(() => {
    useResourcePanelStore.setState({ shownGroupId: "displayed-group" });
  });

  afterEach(() => {
    useChatOutboxStore.getState().clearAll();
    useResourcePanelStore.setState({ groups: {}, shownGroupId: "" });
    useAttachmentPreviewStore.setState({ sets: {}, viewing: null });
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function renderBubble(event: LedgerEvent) {
    await act(async () => {
      root.render(
        <MessageBubble
          event={event}
          actorById={new Map()}
          actors={[]}
          displayNameMap={new Map()}
          agentState={null}
          taskById={new Map()}
          isDark={false}
          groupId="displayed-group"
          groupLabelById={{}}
          onReply={() => undefined}
          onShowRecipients={() => undefined}
        />,
      );
    });
  }

  it("keeps original attachment identity through filtering, reordering and send confirmation", async () => {
    vi.useFakeTimers();
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const optimistic = {
      id: "client-1",
      ts: "2026-11-08T06:00:00Z",
      kind: "chat.message",
      by: "user",
      data: {
        client_id: "client-1",
        _optimistic: true,
        attachments: [
          { path: "unavailable/ignored" },
          { path: "", title: "image.png", mime_type: "image/png", local_preview_url: "blob:image" },
          null,
          { path: "", title: "video.mp4", mime_type: "video/mp4", local_preview_url: "blob:video" },
          {
            path: "",
            title: "notes.md",
            mime_type: "text/markdown",
            local_preview_url: "blob:notes",
          },
        ],
      },
    } as unknown as LedgerEvent;
    const confirmed = {
      id: "event-1",
      ts: "2026-11-08T06:00:01Z",
      group_id: "blob-owner",
      kind: "chat.message",
      by: "user",
      data: {
        client_id: "client-1",
        attachments: [
          { path: "unavailable/ignored" },
          { path: "state/blobs/image", title: "image.png", mime_type: "image/png" },
          null,
          { path: "state/blobs/video", title: "video.mp4", mime_type: "video/mp4" },
          { path: "state/blobs/notes", title: "notes.md", mime_type: "text/markdown" },
        ],
      },
    } as unknown as LedgerEvent;
    useChatOutboxStore.getState().enqueue("displayed-group", "client-1", optimistic);
    await renderBubble(optimistic);
    const click = (selector: string) => {
      const button = host.querySelector<HTMLButtonElement>(selector);
      expect(button).not.toBeNull();
      act(() => button!.click());
    };
    click("[data-image-frame]");
    click('button[aria-label="playVideo"]');
    click('button[aria-label="previewFile"]');
    const pending = useResourcePanelStore.getState().groups["displayed-group"];
    expect(pending.tabs.map((tab) => (tab.kind === "attachment" ? tab.index : -1))).toEqual([
      1, 3, 4,
    ]);
    expect(pending.tabs.map((tab) => (tab.kind === "attachment" ? tab.media : ""))).toEqual([
      "image",
      "video",
      "markdown",
    ]);
    expect(pending.tabs[0]).toMatchObject({
      messageKey: "client:client-1",
      eventId: "",
      blobGroupId: "displayed-group",
      sender: "messageAuthorYou",
      sentAt: "2026-11-08T06:00:00Z",
      localPreviewUrl: "blob:image",
    });

    const reconciliation = reconcileCanonicalOutboxEvent(confirmed, "displayed-group");
    act(() => completeCanonicalOutboxReconciliation("displayed-group", reconciliation));
    await renderBubble(confirmed);
    click("[data-image-frame]");
    const after = useResourcePanelStore.getState().groups["displayed-group"];
    expect(after.tabs).toHaveLength(3);
    expect(after.tabs.map((tab) => (tab.kind === "attachment" ? tab.blobPath : ""))).toEqual([
      "state/blobs/image",
      "state/blobs/video",
      "state/blobs/notes",
    ]);
    for (const tab of after.tabs) {
      expect(tab).toMatchObject({
        eventId: "event-1",
        blobGroupId: "blob-owner",
        sender: "messageAuthorYou",
        sentAt: "2026-11-08T06:00:01Z",
      });
      expect(tab.kind === "attachment" && tab.localPreviewUrl).toBeUndefined();
    }
    act(() => vi.advanceTimersByTime(60_000));
    expect(revoke).toHaveBeenCalledTimes(3);
  });

  const mixedMessage = {
    id: "event-mixed",
    ts: "2026-11-19T10:00:00Z",
    group_id: "blob-owner",
    kind: "chat.message",
    by: "agent-a",
    data: {
      attachments: [
        { path: "state/blobs/chart", title: "chart.png", mime_type: "image/png" },
        { path: "state/blobs/voice", title: "voice.mp3", mime_type: "audio/mpeg" },
        { path: "state/blobs/report", title: "report.pdf", mime_type: "application/pdf" },
        { path: "state/blobs/data", title: "data.zip", mime_type: "application/zip" },
        { path: "state/blobs/photo", title: "photo.png", mime_type: "image/png" },
      ],
    },
  } as unknown as LedgerEvent;

  it("previews over the page without touching the panel while the panel is not on screen", async () => {
    useResourcePanelStore.setState({ shownGroupId: "" });
    await renderBubble(mixedMessage);
    const photo = host.querySelectorAll<HTMLButtonElement>("[data-image-frame]")[1];
    expect(photo).toBeDefined();
    act(() => photo.click());

    expect(useResourcePanelStore.getState().groups["displayed-group"]).toBeUndefined();
    const preview = useAttachmentPreviewStore.getState();
    expect(preview.viewing).toEqual({
      panelGroupId: "displayed-group",
      messageKey: "event-mixed",
      index: 4,
      stepped: false,
    });
    const items = preview.sets[attachmentSetKey("displayed-group", "event-mixed")];
    expect(items.map((item) => [item.resource.index, item.resource.media, item.title])).toEqual([
      [0, "image", "chart.png"],
      [2, "pdf", "report.pdf"],
      [4, "image", "photo.png"],
    ]);
    expect(items[1].resource).toMatchObject({ blobGroupId: "blob-owner", eventId: "event-mixed" });
  });
});
