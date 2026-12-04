// @vitest-environment happy-dom
import { act } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  ROOT_ITEMS,
  listing,
  render,
  mount,
  panel,
  mainArea,
  rowByName,
  edit,
  click,
  fetchWorkspaceListing,
  fetchWorkspaceFile,
  saveWorkspaceFile,
} from "./workspaceFilesTestSupport";

describe("workspace files surfaces", () => {
  it("keeps an Actor's edit and offers a reload when a save conflicts", async () => {
    fetchWorkspaceListing.mockImplementation(async (_group: string, path: string) =>
      listing(path, ROOT_ITEMS),
    );
    fetchWorkspaceFile.mockResolvedValue({
      ok: true,
      result: {
        scope_key: "scope-a",
        scope_url: "/repo",
        path: "README.txt",
        content: "# old\n",
        bytes: 6,
        mime_type: "text/plain",
        binary: false,
        truncated: false,
        sha256: "stale",
      },
    });
    saveWorkspaceFile.mockResolvedValue({
      ok: false,
      error: { code: "workspace_write_conflict", message: "changed on disk" },
    });
    await mount();

    await click(rowByName("README.txt"));
    const editor = mainArea().querySelector("textarea");
    expect(editor?.value).toBe("# old\n");

    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "# edited\n",
      );
      editor?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const save = [...mainArea().querySelectorAll("button")].find(
      (node) => node.getAttribute("title") === "Save",
    );
    expect(save?.disabled).toBe(false);
    await click(save as HTMLElement);

    expect(saveWorkspaceFile).toHaveBeenCalledWith(
      "group-1",
      "README.txt",
      "# edited\n",
      "stale",
      "scope-a",
      "/repo",
    );
    expect(mainArea().textContent).toContain("changed on disk since you opened it");
    const reload = [...mainArea().querySelectorAll("button")].find((node) =>
      node.textContent?.includes("Reload"),
    );
    expect(reload).toBeTruthy();
    // The draft must survive so the user can copy their edit before reloading.
    expect(mainArea().querySelector("textarea")?.value).toBe("# edited\n");
  });

  it("ignores a file response that arrives after the group changed", async () => {
    fetchWorkspaceListing.mockImplementation(async (_group: string, path: string) =>
      listing(path, ROOT_ITEMS),
    );
    let releaseRead: (() => void) | null = null;
    fetchWorkspaceFile.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseRead = () =>
            resolve({
              ok: true,
              result: {
                scope_key: "scope-a",
                scope_url: "/repo",
                path: "README.txt",
                content: "group A secret\n",
                bytes: 15,
                mime_type: "text/plain",
                binary: false,
                truncated: false,
                sha256: "from-a",
              },
            });
        }),
    );
    await mount({ groupId: "group-a" });

    await click(rowByName("README.txt"));
    expect(mainArea().textContent).toContain("chat");

    // The operator switches groups while group A's read is still in flight.
    await render({ groupId: "group-b" });
    await act(async () => {
      releaseRead?.();
      await Promise.resolve();
    });

    expect(mainArea().textContent).toContain("chat");
    expect(mainArea().querySelector("textarea")).toBeNull();
    expect(saveWorkspaceFile).not.toHaveBeenCalled();
  });

  it("explains unavailable links, prevents opening/downloading them and keeps path copying available", async () => {
    fetchWorkspaceListing.mockResolvedValue(
      listing("", [
        {
          name: "broken.json",
          path: "broken.json",
          is_dir: false,
          is_symlink: true,
          unavailable: "missing",
        },
        {
          name: "external",
          path: "external",
          is_dir: false,
          is_symlink: true,
          unavailable: "outside_scope",
        },
      ]),
    );
    const pin = vi.fn();
    const attach = vi.fn();
    const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await mount({ onPinPath: pin, onAttachPath: attach });
    const row = rowByName("broken.json");
    expect(row.textContent).toContain("Link target not found");
    expect(rowByName("external").textContent).toContain("Link target is outside this workspace");
    await click(row);
    for (const key of ["Enter", " ", "ArrowRight"]) {
      await act(async () =>
        row.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })),
      );
    }
    expect(fetchWorkspaceFile).not.toHaveBeenCalled();
    await click(row.querySelector("button")!);
    const actions = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    for (const label of ["Download", "Attach as context", "Pin to a Presentation slot"]) {
      const action = actions.find((item) => item.textContent === label)!;
      expect(action.tagName).toBe("BUTTON");
      expect(action.hasAttribute("disabled")).toBe(true);
      expect(action.hasAttribute("href")).toBe(false);
    }
    await click(actions.find((item) => item.textContent === "Copy relative path")!);
    expect(copy).toHaveBeenCalledWith("broken.json");
    expect(pin).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
    copy.mockRestore();
  });

  it("keeps an unsaved draft when the ignored-file filter is toggled", async () => {
    fetchWorkspaceListing.mockImplementation(async (_group: string, path: string) =>
      listing(path, ROOT_ITEMS),
    );
    fetchWorkspaceFile.mockResolvedValue({
      ok: true,
      result: {
        scope_key: "scope-a",
        scope_url: "/repo",
        path: "README.txt",
        content: "# old\n",
        bytes: 6,
        mime_type: "text/plain",
        binary: false,
        truncated: false,
        sha256: "abc",
      },
    });
    await mount();

    await click(rowByName("README.txt"));
    await edit("# unsaved work\n");

    await click(panel().querySelector<HTMLElement>('[title="File browser options"]')!);
    await click(document.querySelector<HTMLElement>('[role="menuitemcheckbox"]')!);

    expect(mainArea().querySelector("textarea")?.value).toBe("# unsaved work\n");
    expect(fetchWorkspaceListing.mock.calls.at(-1)?.[2]).toEqual({
      showIgnored: false,
      scopeKey: "scope-a",
      scopeUrl: "/repo",
    });
  });

  it("shows why a file failed to open, next to the tree", async () => {
    fetchWorkspaceListing.mockImplementation(async (_group: string, path: string) =>
      listing(path, ROOT_ITEMS),
    );
    fetchWorkspaceFile.mockResolvedValue({
      ok: false,
      error: { code: "NOT_FOUND", message: "Path not found: README.txt" },
    });
    await mount();

    await click(rowByName("README.txt"));

    expect(mainArea().textContent).toContain("chat");
    expect(panel().textContent).toContain("Path not found: README.txt");
    expect(panel().querySelectorAll('[role="treeitem"]')).toHaveLength(2);
  });

  it("hides the pin action when the panel is read-only", async () => {
    fetchWorkspaceListing.mockImplementation(async (_group: string, path: string) =>
      listing(path, ROOT_ITEMS),
    );
    await mount({ readOnly: true, onPinPath: vi.fn() });

    await act(async () => {
      rowByName("README.txt").dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }),
      );
    });

    const labels = [...document.querySelectorAll('[role="menuitem"]')].map(
      (node) => node.textContent,
    );
    expect(labels).toContain("Attach as context");
    expect(labels).not.toContain("Pin to a Presentation slot");
  });

  it("shows a failed subdirectory and retries only when asked", async () => {
    let attempts = 0;
    fetchWorkspaceListing.mockImplementation(async (_group: string, path: string) => {
      if (!path) return listing(path, ROOT_ITEMS);
      attempts += 1;
      return attempts === 1
        ? { ok: false, error: { code: "PERMISSION", message: "Permission denied: src" } }
        : listing(path, [{ name: "recovered.rs", path: "src/recovered.rs", is_dir: false }]);
    });
    await mount();
    await click(rowByName("src"));
    expect(panel().querySelector('[role="alert"]')?.textContent).toContain(
      "Permission denied: src",
    );
    expect(attempts).toBe(1);
    await click(rowByName("src"));
    await click(rowByName("src"));
    expect(attempts).toBe(1);
    const retry = [...panel().querySelectorAll("button")].find(
      (button) => button.textContent === "Retry",
    )!;
    await click(retry);
    expect(attempts).toBe(2);
    expect(panel().querySelector('[role="alert"]')).toBeNull();
    expect(rowByName("recovered.rs")).toBeTruthy();
  });

  it("offers to reveal ignored files and replaces the empty state with results", async () => {
    localStorage.setItem("cccc-workspace-show-ignored", "false");
    fetchWorkspaceListing.mockImplementation(
      async (_group: string, path: string, options: { showIgnored: boolean }) =>
        listing(
          path,
          options.showIgnored
            ? [{ name: "notes.txt", path: "notes.txt", is_dir: false, ignored: true }]
            : [],
        ),
    );
    await mount();
    const status = panel().querySelector('[role="status"]')!;
    expect(status.textContent).toContain("Files may be hidden by Git ignore rules");
    await click(status.querySelector("button")!);
    expect(fetchWorkspaceListing.mock.calls.at(-1)?.[2]).toEqual({
      showIgnored: true,
      scopeKey: "scope-a",
      scopeUrl: "/repo",
    });
    expect(panel().querySelector('[role="status"]')).toBeNull();
    expect(panel().querySelector('[role="treeitem"]')?.textContent).toContain("notes.txt");
  });

  it("shows the attach command only where the covering sheet needs it", async () => {
    await mount({ scopeKey: "", scopeUrl: "", showAttachCommand: false });
    expect(panel().querySelector("code")).toBeNull();
    expect(panel().textContent).toContain("Attach a workspace");
    await render({ scopeKey: "", scopeUrl: "", showAttachCommand: true, readOnly: true });
    expect(panel().querySelector("code")?.textContent).toContain("cccc attach");
    await render({ scopeKey: "", scopeUrl: "", showAttachCommand: false, readOnly: true });
    expect(panel().querySelector("code")).toBeNull();
    expect(panel().textContent).toContain("Attach a workspace");
  });
});
