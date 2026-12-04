import { describe, expect, it } from "vite-plus/test";
import {
  deriveAvatarInitials,
  normalizeAvatarBadge,
  sameAvatarBadge,
  validateAvatarInitials,
} from "./actorAvatarBadge";

describe("actorAvatarBadge", () => {
  it("validates 1-2 trimmed Unicode scalar chars and rejects spaces/control/length > 2", () => {
    expect(validateAvatarInitials("Fe")).toEqual({ ok: true, text: "Fe" });
    expect(validateAvatarInitials(" H ")).toEqual({ ok: true, text: "H" });
    expect(validateAvatarInitials("铁")).toEqual({ ok: true, text: "铁" });
    expect(validateAvatarInitials("铁匠")).toEqual({ ok: true, text: "铁匠" });
    // Two astral scalar chars count as 2 scalars (not 4 UTF-16 code units).
    expect(validateAvatarInitials("🦊🐱")).toEqual({ ok: true, text: "🦊🐱" });

    expect(validateAvatarInitials("")).toEqual({ ok: false });
    expect(validateAvatarInitials("   ")).toEqual({ ok: false });
    expect(validateAvatarInitials("FeO")).toEqual({ ok: false });
    expect(validateAvatarInitials("A B")).toEqual({ ok: false });
    expect(validateAvatarInitials("A\n")).toEqual({ ok: true, text: "A" });
    expect(validateAvatarInitials("A\x00")).toEqual({ ok: false });
  });

  it("derives the first two visible chars preserving casing from title or id", () => {
    expect(deriveAvatarInitials("Fe", "claude-1")).toBe("Fe");
    expect(deriveAvatarInitials("Iron Worker", "claude-1")).toBe("Ir");
    expect(deriveAvatarInitials("  ", "claude-1")).toBe("cl");
    expect(deriveAvatarInitials("A B", "id")).toBe("AB");
    expect(deriveAvatarInitials("铁匠铺", "id")).toBe("铁匠");
    expect(deriveAvatarInitials("", "")).toBe("");
  });

  it("normalizes and compares badges strictly against the 8-color allowlist", () => {
    expect(normalizeAvatarBadge({ text: " Fe ", color: "amber" })).toEqual({
      text: "Fe",
      color: "amber",
    });
    expect(normalizeAvatarBadge({ text: "Fe", color: "#ff0000" })).toBeNull();
    expect(normalizeAvatarBadge({ text: "TooLong", color: "amber" })).toBeNull();
    expect(normalizeAvatarBadge(null)).toBeNull();
    expect(sameAvatarBadge({ text: "Fe", color: "amber" }, { text: "Fe", color: "amber" })).toBe(
      true,
    );
    expect(sameAvatarBadge({ text: "Fe", color: "amber" }, { text: "Fe", color: "teal" })).toBe(
      false,
    );
    expect(sameAvatarBadge(null, undefined)).toBe(true);
  });
});
