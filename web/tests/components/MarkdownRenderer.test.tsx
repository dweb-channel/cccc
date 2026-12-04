// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

const mermaidMock = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));

vi.mock("mermaid", () => ({ default: mermaidMock }));

const TRANSLATIONS: Record<string, string> = {
  "common:copy": "Copy",
  "common:copied": "Copied",
  "common:close": "Close",
  "chat:mermaid.viewSource": "View source",
  "chat:mermaid.viewDiagram": "View diagram",
  "chat:mermaid.diagram": "Mermaid diagram",
  "chat:mermaid.expand": "Expand",
  "chat:mermaid.expandDiagram": "Expand Mermaid diagram",
  "chat:mermaid.previewHint": "Scroll to inspect large diagrams. Press Esc to close.",
  "chat:mermaid.rendering": "Rendering diagram…",
  "chat:mermaid.renderFailed": "Render failed",
  "chat:mermaid.tooLarge": "Too large",
  "chat:table.scrollRegion": "Scrollable table",
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => TRANSLATIONS[key] || key }),
}));

import { MarkdownRenderer } from "../../src/components/MarkdownRenderer";

describe("MarkdownRenderer Mermaid contract", () => {
  it("opens the completed SVG in a keyboard-safe preview without rendering it again", async () => {
    mermaidMock.initialize.mockReset();
    mermaidMock.render.mockReset();
    mermaidMock.render.mockResolvedValue({
      svg: '<svg viewBox="0 0 640 320" data-preview-diagram="true"></svg>',
    });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        <MarkdownRenderer content={"```mermaid\nflowchart TD\n  A --> B\n```"} enableMermaid />,
      );
    });
    await vi.waitFor(() => {
      expect(host.querySelector("[data-preview-diagram=true]")).not.toBeNull();
    });

    const expand = host.querySelector<HTMLButtonElement>("[data-cccc-mermaid-expand]")!;
    expect(expand.hidden).toBe(false);
    const target = host.querySelector<HTMLElement>("[data-cccc-mermaid-target]")!;
    await act(async () => target.click());

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector("[data-preview-diagram=true]")).not.toBeNull();
    expect(dialog.textContent).toContain("Scroll to inspect large diagrams");
    expect(mermaidMock.render).toHaveBeenCalledTimes(1);

    const sourceToggle = Array.from(dialog.querySelectorAll("button")).find(
      (button) => button.textContent === "View source",
    )!;
    await act(async () => sourceToggle.click());
    expect(dialog.textContent).toContain("flowchart TD");

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    await act(async () => root.unmount());
    host.remove();
  });
});

describe("MarkdownRenderer link contract", () => {
  it("opens web addresses in a new tab, and leaves paths, anchors and mailto alone", () => {
    const html = renderToStaticMarkup(
      <MarkdownRenderer
        content={
          "See https://example.com/a?b=1, [the docs](HTTP://example.org/docs) and [a mirror](//example.net/x).\n\n[Write](mailto:team@example.com), [jump](#notes) or [open](/ui/push)."
        }
      />,
    );
    const anchors = [...new DOMParser().parseFromString(html, "text/html").querySelectorAll("a")];

    expect(anchors.map((anchor) => anchor.getAttribute("href"))).toEqual([
      "https://example.com/a?b=1",
      "HTTP://example.org/docs",
      "//example.net/x",
      "mailto:team@example.com",
      "#notes",
      "/ui/push",
    ]);
    expect(anchors.map((anchor) => anchor.getAttribute("target"))).toEqual([
      "_blank",
      "_blank",
      "_blank",
      null,
      null,
      null,
    ]);
    expect(anchors.map((anchor) => anchor.getAttribute("rel"))).toEqual([
      "noopener noreferrer",
      "noopener noreferrer",
      "noopener noreferrer",
      null,
      null,
      null,
    ]);
  });
});
