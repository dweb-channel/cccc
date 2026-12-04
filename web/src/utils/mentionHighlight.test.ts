import { expect, it } from "vite-plus/test";
import { getActorAccentIndex, type Actor } from "../types";
import {
  findMessageLinkRanges,
  findMessageMentionRanges,
  getMessageMentionTokens,
} from "./mentionHighlight";

it("keeps URL punctuation and balanced parentheses in the right places", () => {
  const text = "看 https://example.test/a(b)?q=1，另看 (https://example.test/end).";
  expect(findMessageLinkRanges(text).map((range) => text.slice(range.start, range.end))).toEqual([
    "https://example.test/a(b)?q=1",
    "https://example.test/end",
  ]);
  expect(findMessageLinkRanges("alice@www.example.test https:// invalid://example.test")).toEqual(
    [],
  );
  const long = "https://example.test/path" + ")".repeat(10_000);
  const [link] = findMessageLinkRanges(long);
  expect(long.slice(link.start, link.end)).toBe("https://example.test/path");
});

const actors = [
  { id: "claude-1", title: "Claude" },
  { id: "codex-1", title: "CCCC开发监督" },
] as Actor[];

function marked(text: string, tokens = getMessageMentionTokens(actors, undefined)) {
  return findMessageMentionRanges(text, tokens).map(
    (range) => `${range.kind}:${text.slice(range.start, range.end)}`,
  );
}

it("marks a Group only when the message carries its reference", () => {
  const tokens = getMessageMentionTokens(actors, {
    refs: [
      { kind: "local_group_route", token: "#Target Repo" },
      { kind: "task_ref", token: "#Other" },
    ],
  });
  expect(marked("Ask #Target Repo, not #Other.", tokens)).toEqual(["group:#Target Repo"]);
});

it("skips email addresses and links", () => {
  expect(marked("Mail claude-1@example.com or see https://example.com/@claude-1#all")).toEqual([]);
  const tokens = getMessageMentionTokens([{ id: "例子" }, { id: "example" }] as Actor[], undefined);
  expect(marked("名字@例子.中国 名字@example.com", tokens)).toEqual([]);
  expect(marked("请@例子 看一下，再问@example。", tokens)).toEqual([
    "agent:@例子",
    "agent:@example",
  ]);
});

it("leaves a title that several agents share neutral", () => {
  const tokens = getMessageMentionTokens(
    [
      { id: "a", title: "Reviewer" },
      { id: "b", title: "Reviewer" },
    ] as Actor[],
    undefined,
  );
  const ranges = findMessageMentionRanges("@Reviewer and @a", tokens);
  expect(ranges.map((range) => range.accent)).toEqual([undefined, getActorAccentIndex("a")]);
  const folded = getMessageMentionTokens(
    [
      { id: "a", title: "Review" },
      { id: "b", title: "review" },
    ] as Actor[],
    undefined,
  );
  expect(findMessageMentionRanges("@Review @review", folded).map((range) => range.accent)).toEqual([
    undefined,
    undefined,
  ]);
  const spelled = getMessageMentionTokens(
    [
      { id: "a", title: "@Review" },
      { id: "b", title: "Review" },
    ] as Actor[],
    undefined,
  );
  expect(findMessageMentionRanges("@Review", spelled)[0].accent).toBeUndefined();
});
