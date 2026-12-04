import { expect, it } from "vite-plus/test";

import { chetGeneration } from "./chetIdentity";

it("reads the generation a Group without a stored one gives Chet's messages", () => {
  expect(chetGeneration({ generation: "generation-1", created_at: "2026-01-01T00:00:00Z" })).toBe(
    "generation-1",
  );
  expect(chetGeneration({ generation: "", created_at: "2026-01-01T00:00:00Z" })).toBe(
    "legacy:2026-01-01T00:00:00Z",
  );
  expect(chetGeneration({})).toBe("");
  expect(chetGeneration(null)).toBe("");
});
