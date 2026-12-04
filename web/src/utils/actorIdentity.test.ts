import { expect, it } from "vite-plus/test";
import { actorGenerationIdentity } from "./actorIdentity";

it("uses the registration generation, or the daemon's legacy identity when present", () => {
  expect(actorGenerationIdentity({ id: "a", generation: "new", created_at: "older" })).toBe("new");
  expect(actorGenerationIdentity({ id: "a", created_at: "2026-01-01T00:00:00Z" })).toBe(
    "legacy:2026-01-01T00:00:00Z",
  );
  expect(actorGenerationIdentity({ id: "a", created_at: "" })).toBe("legacy:");
  expect(actorGenerationIdentity({ id: "a" })).toBeUndefined();
});
