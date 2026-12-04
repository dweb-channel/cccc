import { describe, expect, it } from "vite-plus/test";

import {
  addComposerTaskMentionSuggestions,
  getComposerGroupRouteDestination,
  hasComposerGroupRouteToken,
  resolveComposerHashRouting,
  resolveComposerMentionContext,
  type ComposerMentionSuggestion,
} from "./chatMentionSuggestions";

describe("resolveComposerMentionContext", () => {
  const groups = [
    { group_id: "self-agent", title: "Self Agent" },
    { group_id: "g_other", title: "Other" },
  ] as unknown as Parameters<typeof resolveComposerMentionContext>[0]["groups"];

  const ctx = (text: string) => {
    const atIndex = text.lastIndexOf("@");
    return resolveComposerMentionContext({ text, atIndex, selectedGroupId: "g_local", groups });
  };

  it("resolves mentions to the current segment's group, or to the selected group when absent", () => {
    const samples = [
      ["@", "selected", ""],
      ["hello there @", "selected", ""],
      ["ask #self-agent to help @", "destination", "self-agent"],
      ["#not-a-group @", "selected", ""],
      ["#self-agent first line\nsecond line @", "selected", ""],
    ] as const;
    expect(samples.map(([input]) => [input, ctx(input)])).toEqual(
      samples.map(([input, scope, mentionTargetGroupId]) => [
        input,
        { scope, mentionTargetGroupId },
      ]),
    );
  });
});

describe("resolveComposerHashRouting", () => {
  const groups = [
    { group_id: "self-agent", title: "Self Agent" },
    { group_id: "g_other", title: "Other" },
  ] as unknown as Parameters<typeof resolveComposerHashRouting>[0]["groups"];

  it("uses the referenced group for delegation while delivery stays in the originating group", () => {
    for (const text of ["ping #self-agent", "please contact #self-agent about this"]) {
      const routing = resolveComposerHashRouting({ text, selectedGroupId: "g_local", groups });
      expect(routing, text).toMatchObject({
        delegationGroupId: "self-agent",
        destGroupId: "g_local",
      });
    }
  });
});

describe("task options in the # mention menu", () => {
  const groups: ComposerMentionSuggestion[] = [
    { kind: "group", value: "g1", label: "T5 and Release work" },
  ];

  it("puts the five latest active or planned tasks after Group options for bare #", () => {
    const entries = [
      { id: "T080", title: "Completed", status: "done" },
      ...[72, 71, 70, 69, 68, 67].map((id) => ({
        id: `T0${id}`,
        title: "Release work",
        status: id % 2 === 0 ? "active" : "planned",
      })),
    ];
    const items = addComposerTaskMentionSuggestions(groups, "", entries);
    expect(items.map((item) => item.value)).toEqual(["g1", "T072", "T071", "T070", "T069", "T068"]);
  });

  it("includes T005 for partial, unpadded and complete task ID filters", () => {
    const entries = [
      { id: "T052", title: "Release", status: "active" },
      { id: "T005", title: "Check the composer", status: "planned" },
    ];
    const missing = ["T0", "T00", "T5", "T005"].filter(
      (filter) =>
        !addComposerTaskMentionSuggestions(groups, filter, entries).some(
          (item) => item.value === "T005",
        ),
    );
    expect(missing).toEqual([]);
  });

  it("matches title text case-insensitively and leaves a digits-only # alone", () => {
    const entries = [
      { id: "T233", title: "Check 233 for Release", status: "done" },
      { id: "T081", title: "Fix the composer", status: "planned" },
    ];
    expect(
      addComposerTaskMentionSuggestions(groups, "release", entries).map((item) => item.value),
    ).toEqual(["g1", "T233"]);
    expect(addComposerTaskMentionSuggestions(groups, "233", entries)).toBe(groups);
  });
});

describe("hasComposerGroupRouteToken", () => {
  it("keeps a destination group active only while its # route token remains", () => {
    const groups = [{ group_id: "g_sdk", title: "cccc-sdk", topic: "SDK integration" }];

    expect(
      hasComposerGroupRouteToken({
        text: "#cccc-sdk @foreman ",
        destGroupId: "g_sdk",
        selectedGroupId: "g_current",
        groups,
      }),
    ).toBe(true);
    expect(
      hasComposerGroupRouteToken({
        text: "@foreman ",
        destGroupId: "g_sdk",
        selectedGroupId: "g_current",
        groups,
      }),
    ).toBe(false);
  });

  it("does not treat partial issue-style hashes as group route tokens", () => {
    expect(
      hasComposerGroupRouteToken({
        text: "参考 #g_sdk-issue @foreman",
        destGroupId: "g_sdk",
        selectedGroupId: "g_current",
        groups: [{ group_id: "g_sdk", title: "cccc-sdk" }],
      }),
    ).toBe(false);
  });
});

describe("getComposerGroupRouteDestination", () => {
  const groups = [
    { group_id: "g_first", title: "first-group" },
    { group_id: "g_second", title: "second-group" },
  ];

  it("returns to the previous #group route when the later route is removed", () => {
    expect(
      getComposerGroupRouteDestination({
        text: "#first-group @foreman ",
        selectedGroupId: "g_current",
        groups,
      }),
    ).toBe("g_first");
  });
});
