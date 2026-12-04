// @vitest-environment happy-dom

import { beforeEach, describe, expect, it } from "vite-plus/test";

import { clearAuthToken } from "../services/api/base";
import { safeAttachmentFilename } from "./messageAttachmentLinks";

describe("message attachment links", () => {
  beforeEach(() => clearAuthToken());

  it("removes path and header control characters from suggested names", () => {
    expect(safeAttachmentFilename('../folder\\report\r\n"final".txt')).toBe("report_final_.txt");
    expect(safeAttachmentFilename("..", "file")).toBe("file");
  });
});
