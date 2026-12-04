import { describe, expect, it } from "vite-plus/test";

import {
  findComposerMentionAtCaret,
  rebaseComposerMentionTokens,
  replaceComposerMention,
} from "./composerMentionInput";

const trigger = (text: string) => findComposerMentionAtCaret(text, text.length);

describe("mention trigger boundaries", () => {
  it("does not treat non-boundary tokens as mention triggers", () => {
    for (const text of [
      "user@example.com",
      "名字@例子.中国",
      "名字@例子.中国。",
      "https://example.com/#section",
      "https://example.com/?#section",
      "task#123",
      "one\\@two",
    ]) {
      expect(trigger(text), text).toBeNull();
    }
  });
  it("opens a mention at the caret before unspaced CJK text and a dotted filename", () => {
    const text = "请@codex-1看一下README.md";
    const caret = text.indexOf("看");
    expect(findComposerMentionAtCaret(text, caret)).toEqual({
      kind: "agent",
      start: 1,
      end: caret,
      filter: "codex-1",
    });
  });
  it("replaces at the caret, keeps the suffix, and relocates an existing suffix token", () => {
    const oldText = "hello @wo and #group";
    const at = oldText.indexOf("@wo");
    expect(findComposerMentionAtCaret(oldText, at + 3)).toEqual({
      kind: "agent",
      start: at,
      end: at + 3,
      filter: "wo",
    });
    const oldGroup = { start: oldText.indexOf("#group"), end: oldText.length, token: "#group" };
    const next = replaceComposerMention(oldText, { start: at, end: at + 3 }, "@worker");
    expect(next.text).toBe("hello @worker and #group");
    expect(rebaseComposerMentionTokens([oldGroup], next.edit)).toEqual([
      { start: next.text.indexOf("#group"), end: next.text.length, token: "#group" },
    ]);
  });
});
