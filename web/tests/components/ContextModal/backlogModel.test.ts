import { describe, expect, it } from "vite-plus/test";
import type { BacklogEntry, BacklogSection, BacklogSnapshot, Task } from "../../../src/types";
import {
  addTargets,
  appendParagraph,
  backlogErrorText,
  backlogFormDirty,
  entryKey,
  entryRef,
  findEntryById,
  formTarget,
  savedEntryId,
  taskResultParagraph,
  type BacklogForm,
} from "../../../src/components/ContextModal/backlog/backlogModel";

const tr = (_key: string, fallback: string, options?: Record<string, unknown>) =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options?.[name] ?? ""));

function entry(id: string | null, title: string, line: number, body = ""): BacklogEntry {
  return { id, title, line, body, problems: [], tasks: [] };
}

function section(name: string, line: number, entries: BacklogEntry[], closed = false) {
  return { name, line, closed, entries } satisfies BacklogSection;
}

function snapshot(sections: BacklogSection[], overrides: Partial<BacklogSnapshot> = {}) {
  return {
    configured: true,
    scope_key: "s_one",
    scope_url: "file:///repo",
    path: "BACKLOG.md",
    exists: true,
    sha256: "a".repeat(64),
    git: { repository: true, tracked: false, ignored: true },
    problems: [],
    sections,
    ...overrides,
  } satisfies BacklogSnapshot;
}

const base = snapshot([
  section("Now", 3, [entry("aaaaaaaaaaaa", "Sync speed", 5, "Slow on big groups.\n")]),
  section("Later", 9, [entry(null, "Dark mode", 11, "Needs a palette.\n")]),
]);

function editForm(snap: BacklogSnapshot, id: string): BacklogForm & { kind: "edit" } {
  const located = findEntryById(snap, id)!;
  return {
    ...entryRef(located, snap),
    kind: "edit",
    title: located.entry.title,
    body: located.entry.body,
    baseTitle: located.entry.title,
    baseBody: located.entry.body,
    putBack: null,
  };
}

describe("formTarget", () => {
  it("never follows a draft to another file or project folder, even with the same text", () => {
    const form = editForm(base, "aaaaaaaaaaaa");
    expect(formTarget({ ...base, path: "docs/BACKLOG.md" }, form)).toBeNull();
    expect(formTarget({ ...base, scope_key: "s_two" }, form)).toBeNull();
    // Another clone of the same repository shares the project key but not the folder.
    expect(formTarget({ ...base, scope_url: "file:///clone" }, form)).toBeNull();
  });
});

describe("entries that repeat an ID", () => {
  // Copying a topic in an editor copies its hidden ID too.
  const duplicate = (line: number) => ({
    ...entry("cccccccccccc", "Copied topic", line, "Same text.\n"),
    problems: [{ code: "duplicate_id", line, message: "" }],
  });
  const snap = snapshot([section("Now", 1, [duplicate(3), duplicate(7)])]);

  it("are found by neither copy's ID and keep apart by heading line", () => {
    expect(findEntryById(snap, "cccccccccccc")).toBeNull();
    expect(snap.sections[0].entries.map(entryKey)).toEqual(["line:3", "line:7"]);
  });
});

describe("addTargets", () => {
  it("offers the text before the first section when it has entries or nothing else exists", () => {
    expect(addTargets(snapshot([section("", 1, [])]))).toEqual([""]);
    expect(
      addTargets(snapshot([section("", 1, [entry(null, "Loose", 2)]), section("Now", 4, [])])),
    ).toEqual(["", "Now"]);
    expect(addTargets(snapshot([section("", 1, []), section("Now", 4, [])]))).toEqual(["Now"]);
  });
});

describe("task results in the file", () => {
  const task: Task = { id: "T42", title: "Cache tasks", outcome: "Halved the load time." };

  it("writes the outcome and its date, never the task's ID", () => {
    const paragraph = taskResultParagraph(task, "2026-11-11");
    expect(paragraph).toBe("Outcome (2026-11-11): Halved the load time.");
    expect(paragraph).not.toContain("T42");
    expect(taskResultParagraph({ ...task, outcome: "  " }, "2026-11-11")).toBe("");
  });

  it("adds a paragraph after the text with one blank line between", () => {
    expect(appendParagraph("First.\n\n\n", "Next.")).toBe("First.\n\nNext.\n");
    expect(appendParagraph("", "Next.")).toBe("Next.\n");
  });
});

describe("drafts", () => {
  it("counts only typed text as unsaved", () => {
    const form = editForm(base, "aaaaaaaaaaaa");
    expect(backlogFormDirty(form)).toBe(false);
    expect(backlogFormDirty({ ...form, body: "Changed.\n" })).toBe(true);
    expect(
      backlogFormDirty({ ...entryRef(findEntryById(base, "aaaaaaaaaaaa")!, base), kind: "move" }),
    ).toBe(false);
    expect(
      backlogFormDirty({
        scopeKey: "s_one",
        scopeUrl: "file:///repo",
        path: "BACKLOG.md",
        kind: "add",
        section: "Now",
        title: " ",
        body: "",
        putBack: null,
      }),
    ).toBe(false);
  });
});

describe("write failures", () => {
  const partial = (applied: unknown) => ({
    code: "backlog_partial_failure",
    message: "ledger append failed",
    details: { applied },
  });

  it("reads the entry a partly failed write saved", () => {
    expect(
      savedEntryId(partial({ file: { sha256: "c".repeat(64), entry_id: "bbbbbbbbbbbb" } })),
    ).toBe("bbbbbbbbbbbb");
    expect(savedEntryId(partial({}))).toBe("");
    expect(savedEntryId({ code: "backlog_file_conflict", message: "" })).toBe("");
  });

  it("says what was written, and never that nothing was when it is unknown", () => {
    expect(backlogErrorText(partial({}), tr)).toBe(
      "The result could not be confirmed. Reload to see where things stand before trying again.",
    );
    expect(backlogErrorText(partial({ file: { entry_id: "bbbbbbbbbbbb" } }), tr)).toBe(
      "Done so far: the file was saved. The next step is unconfirmed; reload to see where things stand before trying again.",
    );
  });

  it("names the reason the daemon gives", () => {
    const failure = (code: string, reason: string) => ({
      code,
      message: reason,
      details: { reason },
    });
    expect(backlogErrorText(failure("backlog_invalid_entry", "entry_not_found"), tr)).toBe(
      "That entry is not in the current backlog file.",
    );
    expect(backlogErrorText(failure("backlog_ambiguous", "ambiguous_section"), tr)).toContain(
      "Two sections have the same name.",
    );
    expect(backlogErrorText(failure("backlog_invalid_entry", "unterminated_fence"), tr)).toContain(
      "never closed",
    );
    expect(backlogErrorText(failure("backlog_invalid_entry", "structural_body"), tr)).toContain(
      "Use #### for headings",
    );
    expect(backlogErrorText({ code: "backlog_file_conflict", message: "" }, tr)).toContain(
      "nothing was written",
    );
  });
});
