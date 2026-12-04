// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import type { DiffNote } from "./diffNotesModel";
import {
  DIFF_NOTES_STORAGE_KEY,
  diffNotesScope,
  loadDiffNotes,
  useDiffNotesStore,
} from "./diffNotesStore";

const line = { key: "I2", kind: "insert" as const, oldLine: null, newLine: 2, content: "x" };
const draft = (text: string, path = "src/a.ts"): Omit<DiffNote, "id" | "createdAt"> => ({
  path,
  side: "worktree",
  lines: [line],
  text,
});
const SCOPE = diffNotesScope("g1", "s1");

describe("diff notes store", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useDiffNotesStore.setState({ notes: {}, recipients: {} });
  });
  afterEach(() => window.localStorage.clear());

  const notes = (scope = SCOPE) => useDiffNotesStore.getState().notes[scope] ?? [];

  it("edits and removes one note without touching the others", () => {
    const store = useDiffNotesStore.getState();
    store.add(SCOPE, draft("first"));
    store.add(SCOPE, draft("second"));
    const [first, second] = notes();

    store.update(SCOPE, first.id, "first, reworded");
    store.remove(SCOPE, second.id);

    expect(notes().map((note) => note.text)).toEqual(["first, reworded"]);
  });

  it("survives a reload: what was written is read back from this browser", () => {
    useDiffNotesStore.getState().add(SCOPE, draft("kept across reloads"));
    useDiffNotesStore.getState().setRecipient("g1", "codex-1");

    const restored = loadDiffNotes();

    expect(restored.notes[SCOPE].map((note) => note.text)).toEqual(["kept across reloads"]);
    expect(restored.recipients).toEqual({ g1: "codex-1" });
  });

  it("starts empty instead of failing on storage it cannot read", () => {
    window.localStorage.setItem(DIFF_NOTES_STORAGE_KEY, "{not json");
    expect(loadDiffNotes()).toEqual({ notes: {}, recipients: {} });

    window.localStorage.setItem(
      DIFF_NOTES_STORAGE_KEY,
      JSON.stringify({ notes: { [SCOPE]: [{ id: 1 }, null, "x"] }, recipients: [] }),
    );
    expect(loadDiffNotes()).toEqual({ notes: {}, recipients: {} });
  });
});
