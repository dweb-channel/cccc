// @vitest-environment happy-dom

import { describe, expect, it } from "vite-plus/test";

import { MAX_INLINE_COMPOSER_TEXT_BYTES, prepareComposerMessage } from "./prepareComposerMessage";

describe("prepareComposerMessage", () => {
  it("turns oversized UTF-8 text into a timestamped attachment", async () => {
    const text = "界".repeat(Math.floor(MAX_INLINE_COMPOSER_TEXT_BYTES / 3) + 1);

    const result = prepareComposerMessage({ text, files: [], now: Date.UTC(2026, 7, 28, 1, 2, 3) });

    expect(result.converted).toBe(true);
    expect(result.text).toBe("[file] cccc-message-20260828010203.txt");
    expect(result.files).toHaveLength(1);
    expect(result.files[0].name).toBe("cccc-message-20260828010203.txt");
    expect(result.files[0].type).toBe("text/plain;charset=utf-8");
    expect(await result.files[0].text()).toBe(text);
  });
});
