import { describe, expect, it } from "vitest";
import type { ResourceTab } from "../../stores/useResourcePanelStore";
import {
  KEEP_IMAGES,
  NO_RECENT_ATTACHMENTS,
  mountedAttachments,
  noteRecentAttachment,
} from "./attachmentMounts";

const attachment = (key: string, media: "image" | "pdf" | "video" | "markdown" | "text") =>
  ({
    kind: "attachment",
    key,
    title: key,
    messageKey: "m1",
    index: 0,
    media,
    url: `/blob/${key}`,
    name: key,
  }) as unknown as ResourceTab;

function view(tabs: ResourceTab[], order: string[]) {
  let recent = NO_RECENT_ATTACHMENTS;
  for (const key of order) recent = noteRecentAttachment(recent, tabs, key);
  return recent;
}

describe("attachment viewers kept mounted", () => {
  it("keeps the document being read while a series of images is looked through", () => {
    const images = Array.from({ length: KEEP_IMAGES + 2 }, (_, index) =>
      attachment(`img${index}`, "image"),
    );
    const tabs = [attachment("doc", "pdf"), ...images];
    const recent = view(tabs, ["doc", ...images.map((tab) => tab.key)]);
    const mounted = mountedAttachments(tabs, images[images.length - 1].key, recent);
    expect(mounted.has("doc")).toBe(true);
    expect(mounted.has("img0")).toBe(false);
    expect(mounted.has("img1")).toBe(false);
    expect([...mounted].filter((key) => key.startsWith("img"))).toHaveLength(KEEP_IMAGES);
  });

  it("ignores tabs that are not attachments", () => {
    const file = { kind: "workspace", key: "w", title: "w" } as unknown as ResourceTab;
    expect(noteRecentAttachment(NO_RECENT_ATTACHMENTS, [file], "w")).toBe(NO_RECENT_ATTACHMENTS);
    expect(mountedAttachments([file], "w", NO_RECENT_ATTACHMENTS).size).toBe(0);
  });
});
