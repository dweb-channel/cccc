// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { diffNotesScope, useDiffNotesStore } from "../../features/diffNotes/diffNotesStore";
import { useGroupStore } from "../../stores/useGroupStore";
import type { Actor } from "../../types";
import type { WorkspaceFilesController } from "./useWorkspaceFiles";
import { WorkspaceDiffViewer } from "./WorkspaceDiffViewer";

// Network boundary: the one request this feature makes is sending the composed message.
const api = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock("../../services/api", async (original) => ({
  ...(await original<typeof import("../../services/api")>()),
  sendMessage: api.sendMessage,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}${JSON.stringify(values)}` : key,
  }),
}));

const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,5 @@
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 export { a };
`;

describe("notes on a diff", () => {
  let host: HTMLDivElement;
  let root: Root;
  const controller = (path = "src/a.ts", patch = PATCH) =>
    ({
      groupId: "g1",
      scopeKey: "s1",
      changes: {
        patch: { patch, limited: false },
        patchLoading: false,
        patchError: "",
        selection: { path, side: "worktree" },
        status: { repository: true, branch: "main", entries: [], limited: false },
        close: vi.fn(),
      },
      setMode: vi.fn(),
      locatePath: vi.fn(),
      refresh: vi.fn(),
      hasDraftsUnder: () => false,
    }) as unknown as WorkspaceFilesController;
  const render = (files = controller()) =>
    act(async () =>
      root.render(<WorkspaceDiffViewer key={files.changes.selection?.path} files={files} />),
    );
  const lineKey = (key: string) =>
    host.querySelector<HTMLButtonElement>(`button[data-diff-note-line="${key}"]`)!;
  const editor = () => host.querySelector<HTMLElement>("[data-diff-note-editor]");
  const cards = () => [...host.querySelectorAll<HTMLElement>("[data-diff-note]")];
  const bar = () => host.querySelector<HTMLElement>("[data-diff-notes-bar]");
  const button = (within: ParentNode, label: string) =>
    [...within.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === label,
    )!;
  const type = async (text: string) => {
    const field = editor()!.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        field,
        text,
      );
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const addNote = async (key: string, text: string, shiftTo?: string) => {
    await act(async () => lineKey(key).click());
    if (shiftTo)
      await act(async () =>
        lineKey(shiftTo).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })),
      );
    await type(text);
    await act(async () => button(editor()!, "workspaceNotes.save").click());
  };
  const stored = () => useDiffNotesStore.getState().notes[diffNotesScope("g1", "s1")] ?? [];

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    window.localStorage.clear();
    useDiffNotesStore.setState({ notes: {}, recipients: {} });
    useGroupStore.setState({
      selectedGroupId: "g1",
      actors: [
        { id: "claude-1", title: "Lead", enabled: true },
        { id: "codex-1", enabled: true },
        { id: "retired", enabled: false },
      ] as Actor[],
    });
    api.sendMessage.mockReset().mockResolvedValue({ ok: true, result: {} });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("takes a run of lines when a second line number is clicked with Shift", async () => {
    await render();

    await addNote("D2", "Both of these.", "I3");

    expect(stored()[0].lines.map((line) => line.key)).toEqual(["D2", "I2", "I3"]);
    // One note for the run, shown after its last line.
    expect(cards()).toHaveLength(1);
    expect(lineKey("I3").closest("tr")!.nextElementSibling?.contains(cards()[0])).toBe(true);
  });

  it("discards an unsaved note on Cancel and writes nothing for an empty one", async () => {
    await render();
    await act(async () => lineKey("I2").click());
    await type("never mind");
    await act(async () => button(editor()!, "workspaceNotes.cancel").click());
    expect(editor()).toBeNull();

    await act(async () => lineKey("I2").click());
    await act(async () => button(editor()!, "workspaceNotes.save").click());

    expect(stored()).toEqual([]);
    expect(cards()).toEqual([]);
  });

  it("edits and deletes a saved note in place", async () => {
    await render();
    await addNote("I2", "Why 3?");

    await act(async () => button(cards()[0], "workspaceNotes.edit").click());
    await type("Why not 2?");
    await act(async () => button(editor()!, "workspaceNotes.save").click());
    expect(stored().map((note) => note.text)).toEqual(["Why not 2?"]);

    await act(async () => button(cards()[0], "workspaceNotes.delete").click());
    expect(stored()).toEqual([]);
    expect(bar()).toBeNull();
  });

  it("sends every note as one message to the chosen agent, then clears them", async () => {
    await render();
    await addNote("I2", "Why 3?");
    await addNote("N3", "Still exported?");
    const recipients = bar()!.querySelector<HTMLSelectElement>(
      'select[aria-label="workspaceNotes.recipient"]',
    )!;
    // Members who cannot receive are not offered.
    expect([...recipients.options].map((option) => option.value)).toEqual(["claude-1", "codex-1"]);
    await act(async () => {
      recipients.value = "codex-1";
      recipients.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await act(async () => button(bar()!, "workspaceNotes.send").click());

    expect(api.sendMessage).toHaveBeenCalledOnce();
    const [groupId, text, to] = api.sendMessage.mock.calls[0];
    expect(groupId).toBe("g1");
    expect(to).toEqual(["codex-1"]);
    expect(text).toContain("1. `src/a.ts:2`\n```diff\n+const b = 3;\n```\nWhy 3?");
    expect(text).toContain("2. `src/a.ts:4`\n```diff\n export { a };\n```\nStill exported?");
    expect(stored()).toEqual([]);
    expect(cards()).toEqual([]);
    expect(host.querySelector('[role="status"]')?.textContent).toContain("workspaceNotes.sent");
  });

  it("keeps the notes and says why when the message could not be sent", async () => {
    api.sendMessage.mockResolvedValue({
      ok: false,
      error: { code: "fixture", message: "codex-1 is not running" },
    });
    await render();
    await addNote("I2", "Why 3?");

    await act(async () => button(bar()!, "workspaceNotes.send").click());

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("codex-1 is not running");
    expect(stored()).toHaveLength(1);
    expect(cards()).toHaveLength(1);
  });

  it("offers no sending while there is nobody to send to", async () => {
    useGroupStore.setState({ actors: [] });
    await render();
    await addNote("I2", "Why 3?");

    expect(button(bar()!, "workspaceNotes.send").disabled).toBe(true);
    expect(bar()!.textContent).toContain("workspaceNotes.noRecipient");
  });
});
