import { describe, expect, it } from "vite-plus/test";
import { normalizeAssistantVoiceDocument } from "./groups";

describe("Voice Secretary document content", () => {
  it("distinguishes omitted content from an explicitly empty document", () => {
    const document = normalizeAssistantVoiceDocument({ document_id: "d" });
    expect(document?.content).toBeUndefined();
  });
});
