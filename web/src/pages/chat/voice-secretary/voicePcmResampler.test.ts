import { describe, expect, it } from "vite-plus/test";

import { Pcm16Resampler } from "./voicePcmResampler";

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.byteLength;
  }
  return output;
}

describe("Pcm16Resampler", () => {
  it("produces the same 44.1 kHz output regardless of browser chunk boundaries", () => {
    const input = Float32Array.from(
      { length: 4_410 },
      (_, index) => Math.sin((2 * Math.PI * 440 * index) / 44_100) * 0.5,
    );
    const complete = new Pcm16Resampler(44_100).push(input);
    const chunkedResampler = new Pcm16Resampler(44_100);
    const chunks: Uint8Array[] = [];
    for (let offset = 0; offset < input.length; offset += 4_096) {
      chunks.push(chunkedResampler.push(input.slice(offset, offset + 4_096)));
    }

    expect(complete.byteLength / 2).toBe(1_600);
    expect(concatBytes(chunks)).toEqual(complete);
  });
});
