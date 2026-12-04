import { describe, expect, it } from "vite-plus/test";
import type { ChatScrollSnapshot } from "../../stores/useUIStore";
import type { LedgerEvent } from "../../types";
import { pickScrollFocusTarget, resolveInitialChatScroll } from "./chatScrollFocus";

const message = (id: string, extra: Record<string, unknown> = {}): LedgerEvent => ({
  id,
  kind: "chat.message",
  by: "agent",
  data: { text: id, ...extra },
});
const conversation = ["a", "b", "c", "d", "e", "f", "g"].map((id) => message(id));
const pick = (focusId: string, view: string[], conv = conversation) =>
  pickScrollFocusTarget({ focusId, conversation: conv, view: view.map((id) => message(id)) });

describe("pickScrollFocusTarget", () => {
  it("keeps the message being read when the new view has it", () => {
    expect(pick("d", ["b", "d", "f"])).toBe("d");
  });

  it("never picks an optimistic row", () => {
    const conv = [message("a"), message("b", { _optimistic: true }), message("c")];
    const view = [message("b", { _optimistic: true }), message("c")];
    expect(pickScrollFocusTarget({ focusId: "b", conversation: conv, view })).toBe("");
    expect(pickScrollFocusTarget({ focusId: "a", conversation: conv, view })).toBe("c");
  });

  it("returns nothing when the message is not loaded or the view shares nothing", () => {
    expect(pick("z", ["b", "f"])).toBe("");
    expect(pick("d", ["x", "y"])).toBe("");
    expect(pick("", ["d"])).toBe("");
  });
});

describe("resolveInitialChatScroll", () => {
  // Read in All: the top-edge row is b, the message being read is d, 40px above the top.
  const saved: ChatScrollSnapshot = {
    coordinateVersion: 1,
    mode: "detached",
    anchorId: "b",
    offsetPx: 12,
    scrollTop: 900,
    updatedAt: 1,
    viewKey: "g:live:all:[]",
    focusId: "d",
    focusOffsetPx: 40,
  };
  const open = (
    viewKey: string,
    view: string[],
    snapshot: ChatScrollSnapshot | null = saved,
    exactOnly = false,
  ) =>
    resolveInitialChatScroll({
      snapshot,
      viewKey,
      conversation,
      view: view.map((id) => message(id)),
      exactOnly,
    });

  describe("with the messages that were on screen", () => {
    // On screen in All: d across the middle, being read, 40px above the top; e and f below it.
    const onScreen: ChatScrollSnapshot = {
      ...saved,
      visible: [
        { id: "d", offsetPx: 40 },
        { id: "e", offsetPx: -160 },
        { id: "f", offsetPx: -240 },
      ],
    };

    it("falls back to a marked neighbour only when nothing on screen is shown", () => {
      expect(open("g:live:mail:[]", ["a", "g"], onScreen)).toEqual({
        anchorId: "a",
        highlight: true,
      });
    });
  });

  describe("from a place at the bottom", () => {
    const atBottom: ChatScrollSnapshot = {
      coordinateVersion: 1,
      mode: "follow",
      anchorId: "",
      offsetPx: 0,
      updatedAt: 1,
      viewKey: "g:live:mail:[]",
    };

    it("opens at the bottom of the same view, or of another without a touched message", () => {
      expect(open("g:live:mail:[]", ["c", "f"], atBottom)).toEqual({});
      expect(
        open(
          "g:live:all:[]",
          conversation.map((m) => String(m.id)),
          atBottom,
        ),
      ).toEqual({});
    });
  });

  it("uses the top-edge row when no message being read was saved", () => {
    const plain = { ...saved, focusId: undefined, focusOffsetPx: undefined };
    expect(open("g:live:user:[]", ["b"], plain)).toEqual({ anchorId: "b", anchorOffsetPx: 12 });
  });
});
