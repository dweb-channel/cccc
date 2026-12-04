import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  resourceKey,
  type GroupPanel,
  type ResourceDescriptor,
  type ResourceTab,
} from "./resourcePanelModel";
import { readResourcePanels, serializeResourcePanels } from "./resourcePanelPersistence";

const file = (path: string): ResourceTab => ({
  kind: "workspace",
  scopeKey: "s1",
  scopeUrl: "/repo",
  path,
  title: path,
  key: `workspace:s1:/repo:${path}`,
});
const tab = (resource: ResourceDescriptor): ResourceTab => ({
  ...resource,
  key: resourceKey(resource),
  title: "fixture",
});
const panel = (tabs: ResourceTab[], patch: Partial<GroupPanel> = {}): GroupPanel => ({
  tabs,
  activeKey: tabs[0]?.key ?? "",
  open: true,
  maximized: true,
  closed: [],
  split: null,
  ...patch,
});
const storage = (raw: string | null) => ({ getItem: () => raw });

afterEach(() => vi.unstubAllGlobals());

it("writes an allowlist, including only confirmed attachment and quote identities", () => {
  const quote = tab({
    kind: "presentation",
    slotId: "slot-1",
    slotIndex: 1,
    refKey: "event:0",
    focusEventId: "event",
    focusRef: {
      kind: "presentation_ref",
      slot_id: "slot-1",
      href: "https://invalid.test/?secret=fixture-only-secret",
      excerpt: "fixture-only-excerpt",
      locator: { extra: "fixture-only-locator" },
    },
  });
  const confirmed = tab({
    kind: "attachment",
    messageKey: "client",
    eventId: "confirmed",
    index: 0,
    blobGroupId: "other-group",
    blobPath: "state/blobs/fixture",
    media: "pdf",
    isSvg: false,
    localPreviewUrl: "blob:fixture-only-local",
  });
  const pending = tab({
    kind: "attachment",
    messageKey: "pending",
    eventId: "",
    index: 0,
    blobGroupId: "g",
    blobPath: "state/blobs/pending",
    media: "image",
    isSvg: false,
  });
  const raw = serializeResourcePanels({ g: panel([quote, confirmed, pending]) });
  for (const forbidden of [
    "focusRef",
    "href",
    "excerpt",
    "locator",
    "localPreviewUrl",
    "fixture-only",
    "pending",
  ])
    expect(raw).not.toContain(forbidden);
  expect(readResourcePanels(storage(raw)).g.tabs).toMatchObject([
    { kind: "presentation", focusEventId: "event", refKey: "event:0" },
    { kind: "attachment", eventId: "confirmed", blobGroupId: "other-group" },
  ]);
});

it("recomputes keys, removes duplicates and clamps a restored divider", () => {
  const a = { ...file("a.md"), key: "untrusted-key" };
  const canonical = "workspace:s1:/repo:a.md";
  const raw = JSON.stringify({
    v: 1,
    groups: {
      g: panel([a, a], {
        activeKey: canonical,
        split: { left: canonical, right: canonical, focus: "right", ratio: 9 },
      }),
    },
  });
  const result = readResourcePanels(storage(raw)).g;
  expect(result.tabs).toEqual([file("a.md")]);
  expect(result.split).toEqual({ left: canonical, right: canonical, focus: "right", ratio: 0.8 });
});

it("ignores missing, malformed and unsupported saved sessions", () => {
  const persisted = [null, "broken JSON", '{"v":2,"groups":{}}', '{"v":1,"groups":[]}'];
  expect(persisted.map((raw) => [raw, readResourcePanels(storage(raw))])).toEqual(
    persisted.map((raw) => [raw, {}]),
  );
});

it("does not let malformed tabs or quote indices into the restored state", () => {
  const invalid = {
    kind: "presentation",
    slotId: "slot-1",
    slotIndex: 1,
    refKey: "event:NaN",
    focusEventId: "event",
    title: "bad quote",
  };
  const raw = JSON.stringify({
    v: 1,
    groups: {
      g: {
        ...panel([file("a.md")]),
        tabs: [null, invalid, { kind: "workspace", title: "missing path" }, file("a.md")],
      },
    },
  });
  expect(readResourcePanels(storage(raw)).g.tabs).toEqual([file("a.md")]);
});
