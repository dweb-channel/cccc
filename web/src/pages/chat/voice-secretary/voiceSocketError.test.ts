import { describe, expect, it, vi } from "vite-plus/test";
import { queueVoiceSocketError } from "./voiceSocketError";

describe("voice socket error ordering", () => {
  it("ignores errors from a run which ended while earlier messages were processing", async () => {
    let active = true;
    const pending = Promise.resolve().then(() => {
      active = false;
    });
    const report = vi.fn();
    await queueVoiceSocketError(pending, () => !active, report);
    expect(report).not.toHaveBeenCalled();
  });
});
