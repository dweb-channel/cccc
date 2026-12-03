// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, vi, it } from "vite-plus/test";
import { TrackerImportPanel, TrackerRefreshButton } from "./TrackerIssues";
import { createContextModalUi } from "../ui";
import { apiJson } from "../../../services/api/base";
vi.mock("../../../services/api/base", () => ({ apiJson: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const tr = (_key: string, fallback: string) => fallback;
it("lists, follows the cursor, imports the selected issue and refreshes by local revision", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const changed = vi.fn();
  const row = {
    key: "12",
    title: "Issue title",
    status: "active",
    priority: "high",
    url: "https://github.com/org/repo/issues/12",
    task_id: null,
  };
  vi.mocked(apiJson).mockImplementation(async (path, init) => {
    if (path.includes("/list?"))
      return {
        ok: true,
        result: {
          instance: "org/repo",
          issues: path.includes("cursor=p2") ? [{ ...row, key: "13", title: "Next issue" }] : [row],
          next_cursor: path.includes("cursor=p2") ? null : "p2",
        },
      };
    expect(init?.method).toBe("POST");
    return { ok: true, result: { task_id: "T7", reused: false } };
  });
  const button = (text: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
  const ui = createContextModalUi(false);
  try {
    await act(async () =>
      root.render(
        <TrackerImportPanel groupId="g1" tr={tr} ui={ui} onChanged={changed} onClose={() => {}} />,
      ),
    );
    expect(host.textContent).toContain("Issue title");
    await act(async () => button("Next page").click());
    expect(host.textContent).toContain("Next issue");
    await act(async () => button("Import").click());
    const call = vi.mocked(apiJson).mock.calls.find(([p]) => p.endsWith("/import"));
    expect(call?.[0]).toBe("/api/v1/groups/g1/trackers/import");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      provider: "github",
      instance: "org/repo",
      key: "13",
    });
    expect(host.textContent).toContain("T7");
    expect(changed).toHaveBeenCalledOnce();
    const source = {
      kind: "tracker" as const,
      provider: "github" as const,
      instance: "org/repo",
      key: "12",
      title_at_import: "Issue",
      url: row.url,
      synced_at: "2026-12-01T00:00:00Z",
    };
    await act(async () =>
      root.render(
        <TrackerRefreshButton
          task={{ id: "T7", rev: 4, source }}
          groupId="g1"
          tr={tr}
          ui={ui}
          disabled={false}
          onChanged={changed}
        />,
      ),
    );
    await act(async () => button("Refresh from source").click());
    const refresh = vi.mocked(apiJson).mock.calls.at(-1);
    expect(refresh?.[0]).toBe("/api/v1/groups/g1/trackers/refresh");
    expect(JSON.parse(String(refresh?.[1]?.body))).toEqual({ task_id: "T7", if_task_rev: 4 });
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("switches provider via segmented radio and maps missing route errors to guidance", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.mocked(apiJson).mockImplementation(async (path) => {
    if (path.includes("provider=jira")) {
      return { ok: false, error: { code: "tracker_not_configured", message: "missing" } };
    }
    return { ok: false, error: { code: "http_404", message: "API route not found" } };
  });
  const ui = createContextModalUi(false);
  try {
    await act(async () =>
      root.render(
        <TrackerImportPanel groupId="g1" tr={tr} ui={ui} onChanged={vi.fn()} onClose={() => {}} />,
      ),
    );
    expect(host.querySelector("select")).toBeNull();
    expect(host.textContent).not.toContain("API route not found");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Issue import is unavailable on the current server.",
    );

    const jiraRadio = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent?.trim() === "Jira",
    );
    expect(jiraRadio).toBeDefined();
    await act(async () => jiraRadio!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Choose a source in Group settings → Issue sources.",
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
