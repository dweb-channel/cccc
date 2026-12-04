import { expect, it } from "vite-plus/test";
import type { Task } from "../../types";
import { taskSearchMatch, taskSearchTextMatch } from "./taskSearchExcerpt";

const task = (fields: Partial<Task>): Task => ({ id: "T7", title: "Board polish", ...fields });

it("never splits a character or emoji at the edge of the quote", () => {
  const family = "👨‍👩‍👧";
  const notes = `${family.repeat(30)} needle ${"😀".repeat(80)}`;
  const found = taskSearchMatch(task({ notes }), "needle");
  expect(found?.match).toBe("needle");
  // Each emoji counts double, which keeps the match within the quote's two lines.
  expect(found?.before).toBe(`…${family.repeat(9)} `);
  expect(found?.after).toBe(` ${"😀".repeat(59)}…`);
});

// Speed is measured separately (2M characters: 10–19 ms in Node 24); a wall
// clock limit here would fail on a busy CI runner.
it("finds and maps matches in very long notes, also when casing lengthens a character", () => {
  for (const notes of [
    `${"x".repeat(2_000_000)} late match`,
    // One İ sends the search down the path that maps offsets back.
    `İ${"x".repeat(2_000_000)} late match`,
    `${"x".repeat(2_000_000)}İ late match`,
  ]) {
    const found = taskSearchMatch(task({ notes }), "late");
    expect(found?.match).toBe("late");
    expect(found?.after).toBe(" match");
  }
  // A match right after a chunk edge, with an İ before it, maps exactly.
  const edge = `İ${"y".repeat(4094)}ZZ tail`;
  expect(taskSearchMatch(task({ notes: edge }), "zz")?.match).toBe("ZZ");
});

it("finds every daemon-searchable field without assuming a rendered width", () => {
  const fields = ["title", "id", "outcome", "notes", "assignee", "priority", "handoff_to"] as const;
  for (const field of fields) {
    const text = `prefix needle-${field} suffix`;
    const value = task({ [field]: text });
    const found = taskSearchMatch(value, `NEEDLE-${field.toUpperCase()}`);
    expect(found?.field).toBe(field);
    expect(text.slice(found!.start, found!.end)).toBe(`needle-${field}`);
    expect(found?.match).toBe(`needle-${field}`);
  }
  expect(taskSearchMatch(task({ notes: "nothing" }), "   ")).toBeNull();
  expect(taskSearchMatch(task({ notes: "nothing" }), "absent")).toBeNull();
});

it("returns indexes for the exact displayed title, including casing expansion and emoji", () => {
  const text = "  İ🌟ZEBRA  ";
  const found = taskSearchTextMatch(text, "zebra");
  expect(found).toEqual([5, 10]);
  expect(text.slice(...found!)).toBe("ZEBRA");
  const trimmed = text.trim();
  expect(trimmed.slice(...taskSearchTextMatch(trimmed, "zebra")!)).toBe("ZEBRA");
  expect(taskSearchTextMatch(text, " ")).toBeNull();
  expect(taskSearchTextMatch(text, "absent")).toBeNull();
});
