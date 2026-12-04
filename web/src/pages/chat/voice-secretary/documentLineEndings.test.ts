import { describe, expect, it } from "vite-plus/test";
import {
  documentLineEnding,
  documentTextareaText,
  serializeDocumentText,
} from "./documentLineEndings";

describe("Voice Secretary document line endings", () => {
  it("detects the source convention and serializes edits with the same line ending", () => {
    const samples = [
      ["first\r\nsecond\r\n", "\r\n"],
      ["first\nsecond\n", "\n"],
      ["first\rsecond\r", "\r"],
      ["first\r\nsecond\n", "\n"],
      ["no break", "\n"],
    ] as const;
    const results = samples.map(([source, ending]) => {
      const edited = `${documentTextareaText(source)}added\n`;
      return {
        source,
        detected: documentLineEnding(source),
        serialized: serializeDocumentText(edited, ending),
      };
    });
    expect(results).toEqual(
      samples.map(([source, ending]) => ({
        source,
        detected: ending,
        serialized: `${documentTextareaText(source)}added\n`.replace(/\n/g, ending),
      })),
    );
  });
});
