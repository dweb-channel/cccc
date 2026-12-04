import { describe, expect, it } from "vite-plus/test";

import type { GroupMeta } from "../types";
import {
  createComposerGroupMentionToken,
  resolveSelectedComposerGroupMentionTargets,
  resolveControlledComposerMentionContext,
  resolveSelectedComposerGroupMention,
} from "./composerGroupMentions";

const groups = [
  { group_id: "g_local", title: "Local" },
  { group_id: "self-agent", title: "Self Agent" },
] as unknown as GroupMeta[];

describe("composer group mention tokens", () => {
  it("resolves the last selected live group token", () => {
    const text = "#Self Agent first #Self Agent second";
    const first = createComposerGroupMentionToken({
      groupId: "self-agent",
      token: "#Self Agent",
      start: 0,
    })!;
    const second = createComposerGroupMentionToken({
      groupId: "self-agent",
      token: "#Self Agent",
      start: 18,
    })!;
    expect(
      resolveSelectedComposerGroupMention({
        text,
        selectedGroupId: "g_local",
        groups,
        tokens: [first, second],
      }),
    ).toEqual(second);
  });

  it("deduplicates repeated group delegation targets by first live occurrence", () => {
    const text = "#Self Agent first #Self Agent second";
    const first = createComposerGroupMentionToken({
      groupId: "self-agent",
      token: "#Self Agent",
      start: 0,
    })!;
    const second = createComposerGroupMentionToken({
      groupId: "self-agent",
      token: "#Self Agent",
      start: 18,
    })!;

    expect(
      resolveSelectedComposerGroupMentionTargets({
        text,
        selectedGroupId: "g_local",
        groups,
        tokens: [first, second],
      }),
    ).toEqual([first]);
  });

  it("uses only selected # tokens to switch @ suggestions to destination scope", () => {
    const text = "copied #Self Agent @local\nask #Self Agent @remote";
    const selected = createComposerGroupMentionToken({
      groupId: "self-agent",
      token: "#Self Agent",
      start: text.lastIndexOf("#Self Agent"),
    })!;
    expect(
      resolveControlledComposerMentionContext({
        text,
        atIndex: text.indexOf("@local"),
        tokens: [selected],
      }),
    ).toEqual({ scope: "selected", mentionTargetGroupId: "" });
    expect(
      resolveControlledComposerMentionContext({
        text,
        atIndex: text.indexOf("@remote"),
        tokens: [selected],
      }),
    ).toEqual({ scope: "destination", mentionTargetGroupId: "self-agent" });
  });
});
