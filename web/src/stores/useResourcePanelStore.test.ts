import { beforeEach, describe, expect, it } from "vitest";
import { resourceKey, useResourcePanelStore } from "./useResourcePanelStore";

const image = (messageKey: string, index = 0) =>
  ({
    kind: "attachment",
    messageKey,
    eventId: "",
    index,
    blobGroupId: "g1",
    blobPath: `state/blobs/${messageKey}-${index}`,
    media: "image",
    isSvg: false,
  }) as const;
const file = (path: string, scopeUrl = "/repo") =>
  ({ kind: "workspace", scopeKey: "s1", scopeUrl, path }) as const;
const state = () => useResourcePanelStore.getState();

describe("resource panel store", () => {
  beforeEach(() => {
    useResourcePanelStore.setState({ groups: {}, dock: "right", generation: 0 });
  });

  it("leaves the split view and maximized size with the last tab", () => {
    state().open("g1", image("m1"), "1");
    state().open("g1", image("m2"), "2");
    const keys = state().groups.g1.tabs.map((tab) => tab.key);
    state().setSplit("g1", { left: keys[0], right: keys[1], focus: "right", ratio: 0.5 });
    state().setMaximized("g1", true);
    state().closeTabs("g1", keys);
    expect(state().groups.g1).toMatchObject({
      tabs: [],
      open: true,
      maximized: false,
      split: null,
    });
  });

  it("follows a renamed file or folder, keeping the selection and what was closed", () => {
    state().open("g1", file("docs/a.md"), "a.md");
    state().open("g1", file("docs/sub/b.md"), "b.md");
    state().open("g1", file("docs/a.md", "/other"), "a.md");
    state().open("g1", file("notes.md"), "notes.md");
    state().closeTabs("g1", [resourceKey(file("notes.md"))]);
    state().activate("g1", resourceKey(file("docs/sub/b.md")));
    state().moveWorkspacePath("g1", "s1", "/repo", "docs", "guide");
    state().moveWorkspacePath("g1", "s1", "/repo", "notes.md", "notes/todo.md");
    const panel = state().groups.g1;
    expect(panel.tabs.map((tab) => [tab.key, tab.title])).toEqual([
      [resourceKey(file("guide/a.md")), "a.md"],
      [resourceKey(file("guide/sub/b.md")), "b.md"],
      // The same path under another root is another file.
      [resourceKey(file("docs/a.md", "/other")), "a.md"],
    ]);
    expect(panel.activeKey).toBe(resourceKey(file("guide/sub/b.md")));
    expect(panel.closed[0].tabs.map((tab) => [tab.key, tab.title])).toEqual([
      [resourceKey(file("notes/todo.md")), "todo.md"],
    ]);
  });

  it("renames a tab without selecting it or showing the panel", () => {
    state().open("g1", file("a.md"), "a.md");
    state().setOpen("g1", false);
    const slot = { kind: "presentation", slotId: "slot-1", slotIndex: 1, refKey: "live" } as const;
    state().ensure("g1", slot, "Old card");
    const before = state().generation;
    state().retitle("g1", resourceKey(slot), "New card");
    const panel = state().groups.g1;
    expect(panel.tabs.find((tab) => tab.key === resourceKey(slot))?.title).toBe("New card");
    expect(panel.activeKey).toBe(resourceKey(file("a.md")));
    expect(panel.open).toBe(false);
    expect(state().generation).toBe(before);
  });
});
