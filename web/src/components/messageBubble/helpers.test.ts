import { describe, expect, it } from "vitest";
import { mayContainMarkdown } from "./helpers";

describe("mayContainMarkdown", () => {
  it("still recognises the other Markdown it covered before", () => {
    expect(mayContainMarkdown("Use `cargo test` here")).toBe(true);
    expect(mayContainMarkdown("- one\n- two")).toBe(true);
    expect(mayContainMarkdown("[cccc] Attachments:\n**bold**")).toBe(false);
  });
});
