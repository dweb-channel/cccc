import { describe, expect, it } from "vite-plus/test";
import {
  isImageAttachment,
  isRedundantWecomImagePlaceholder,
  isSvgAttachment,
} from "../../src/utils/messageAttachments";

describe("messageAttachments", () => {
  it("recognizes SVG attachments from mime type", () => {
    const attachment = {
      kind: "file",
      path: "state/blobs/sha_demo.svg",
      title: "demo.svg",
      mime_type: "image/svg+xml",
    };
    expect(isImageAttachment(attachment)).toBe(true);
    expect(isSvgAttachment(attachment)).toBe(true);
  });

  it("keeps non-wecom or non-image placeholder text visible", () => {
    const imageAttachment = {
      kind: "image",
      path: "state/blobs/sha_demo.png",
      title: "demo.png",
      mime_type: "image/png",
    };
    const fileAttachment = {
      kind: "file",
      path: "state/blobs/sha_demo.txt",
      title: "demo.txt",
      mime_type: "text/plain",
    };
    expect(isRedundantWecomImagePlaceholder("[image]", [imageAttachment], "telegram")).toBe(false);
    expect(isRedundantWecomImagePlaceholder("需要人工确认", [imageAttachment], "wecom")).toBe(
      false,
    );
    expect(isRedundantWecomImagePlaceholder("[image]", [fileAttachment], "wecom")).toBe(false);
  });
});
