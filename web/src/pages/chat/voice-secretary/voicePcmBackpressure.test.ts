import { describe, expect, it } from "vite-plus/test";
import { queueVoicePcmFrame } from "./voicePcmBackpressure";

describe("voice PCM backpressure", () => {
  it("rejects a single frame larger than the bounded pending queue", () => {
    const pending: Uint8Array[] = [];
    const oversized = new Uint8Array(256 * 1024 + 1);

    const result = queueVoicePcmFrame(null, pending, oversized);

    expect(result.droppedBytes).toBe(oversized.byteLength);
    expect(pending).toHaveLength(0);
  });
});
