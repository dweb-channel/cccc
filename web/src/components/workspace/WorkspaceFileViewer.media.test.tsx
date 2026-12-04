// @vitest-environment happy-dom
import type { Window as HappyWindow } from "happy-dom";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { WorkspaceFile } from "../../types";
import { WorkspaceFileViewer } from "./WorkspaceFileViewer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock("../viewer/PdfCanvasViewer", () => ({
  PdfCanvasViewer: ({ href }: { href: string }) => <div data-pdf-canvas-viewer={href} />,
}));

let root: Root;
let host: HTMLDivElement;
const noop = () => undefined;
const file = (path: string, mime: string): WorkspaceFile => ({
  scope_key: "scope-a",
  scope_url: "/project a",
  path,
  mime_type: mime,
  bytes: 3_000_000,
  content: "",
  binary: true,
  truncated: true,
  sha256: "",
});

function Harness({ file, readOnly = false }: { file: WorkspaceFile; readOnly?: boolean }) {
  const [draft, setDraft] = useState(file.content);
  const [reloadVersion, setReloadVersion] = useState(0);
  return (
    <WorkspaceFileViewer
      groupId="g_a"
      file={file}
      draft={draft}
      setDraft={setDraft}
      isDark={false}
      readOnly={readOnly}
      saving={false}
      error=""
      conflict={false}
      onClose={noop}
      onSave={async () => true}
      reloadVersion={reloadVersion}
      onReload={() => setReloadVersion((value) => value + 1)}
      onAttach={noop}
    />
  );
}
const render = (file: WorkspaceFile, readOnly = false, key?: string) =>
  act(async () => root.render(<Harness key={key} file={file} readOnly={readOnly} />));
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // Native PDF loading is exercised by the isolated real-browser HTTP probe.
  (window as unknown as HappyWindow).happyDOM.settings.disableIframePageLoading = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  (window as unknown as HappyWindow).happyDOM.settings.disableIframePageLoading = false;
});

it("opens editable and read-only text despite media extension hints", async () => {
  for (const [path, mime] of [
    ["module.ts", "video/vnd.dlna.mpeg-tts"],
    ["playlist.m3u", "audio/x-mpegurl"],
    ["settings.json", "application/json"],
    ["Dockerfile", "application/octet-stream"],
  ]) {
    const source = {
      ...file(path, mime),
      binary: false,
      truncated: false,
      content: "export const value = 1;\n",
      bytes: 24,
      sha256: "source-digest",
    };
    await render(source, false, path);
    expect(host.querySelector("video, audio, img, iframe"), path).toBeNull();
    expect(host.querySelector("textarea")?.value, path).toBe(source.content);
    await render(source, true, path);
    expect(host.querySelector("textarea"), path).toBeNull();
    expect(host.querySelector("pre")?.textContent, path).toBe(source.content);
  }
});

it("keeps oversized TypeScript on the text limit path and binary TS on the video path", async () => {
  await render({ ...file("large.ts", "video/vnd.dlna.mpeg-tts"), binary: false });
  expect(host.querySelector("video, textarea")).toBeNull();
  expect(host.textContent).toContain("too large for the text viewer");
  expect(host.querySelector("a[download]")).not.toBeNull();
  await render({ ...file("stream.ts", "video/vnd.dlna.mpeg-tts"), binary: true });
  expect(host.querySelector("video")?.controls).toBe(true);
});

it("uses native video controls and metadata preload, resets failures when files change", async () => {
  await render(file("clip.mp4", "video/mp4"), true);
  const video = host.querySelector("video")!;
  expect(video.controls).toBe(true);
  expect(video.autoplay).toBe(false);
  expect(video.preload).toBe("metadata");
  expect(video.hasAttribute("playsinline")).toBe(true);
  await act(async () => video.dispatchEvent(new Event("error")));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("workspaceVideoUnavailable");
  expect(host.querySelector("a[download]")).not.toBeNull();
  expect(host.querySelector("video")).toBeNull();
  await render(file("next.webm", "video/webm"));
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector("video")?.src).toContain("next.webm");
});

it("keeps SVG source editing and draft preview inert without discarding unsaved edits", async () => {
  const svg = {
    ...file("drawing.svg", "image/svg+xml"),
    binary: false,
    truncated: false,
    content: '<svg xmlns="http://www.w3.org/2000/svg"/>',
    sha256: "old",
  };
  await render(svg);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="workspaceViewSource"]')!.click(),
  );
  const editor = host.querySelector("textarea")!;
  const draft =
    '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><text>draft</text></svg>';
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(
      editor,
      draft,
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="workspacePreview"]')!.click(),
  );
  expect(host.querySelector("img")?.src).toBe(`data:image/svg+xml,${encodeURIComponent(draft)}`);
  expect(host.querySelector("[onload]")).toBeNull();
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="workspaceViewSource"]')!.click(),
  );
  expect(host.querySelector("textarea")?.value).toBe(draft);
  await render(file("next.png", "image/png"));
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.querySelector("img")).not.toBeNull();
});

it("does not expose source editing for oversized SVG or pretend other binary files are videos", async () => {
  await render(file("large.svg", "image/svg+xml"));
  expect(host.querySelector('[aria-label="workspaceViewSource"]')).toBeNull();
  expect(host.querySelector("img")).not.toBeNull();
  await render({ ...file("archive.zip", "application/zip"), truncated: false, binary: true });
  expect(host.querySelector("video, img, textarea")).toBeNull();
  expect(host.querySelector("a[download]")).not.toBeNull();
});

it("uses native audio controls without autoplay and retains download after decoding errors", async () => {
  await render(file("recording.mp3", "audio/mpeg"));
  const audio = host.querySelector("audio")!;
  expect(audio.controls).toBe(true);
  expect(audio.autoplay).toBe(false);
  expect(audio.preload).toBe("metadata");
  await act(async () => audio.dispatchEvent(new Event("error")));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("workspaceAudioUnavailable");
  expect(host.querySelector("a[download]")).not.toBeNull();
});

it("renders tables by default and preserves CRLF when switching to source, editing and previewing", async () => {
  await render({
    ...file("table.csv", "text/csv"),
    binary: false,
    truncated: false,
    content: 'name,details\r\nAlice,"one, two"\r\n',
  });
  expect(host.querySelector("table")?.textContent).toContain("one, two");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="workspaceViewSource"]')!.click(),
  );
  const editor = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(
      editor,
      'name,details\nAlice,"changed, text"\n',
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="workspacePreview"]')!.click(),
  );
  expect(host.querySelector("table")?.textContent).toContain("changed, text");
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="workspaceViewSource"]')!.click(),
  );
  expect(host.querySelector("textarea")?.value).toContain("changed, text");
});

it("reloads images, video and PDF even when file metadata is unchanged", async () => {
  for (const [path, mime, selector] of [
    ["drawing.png", "image/png", "img"],
    ["clip.mp4", "video/mp4", "video"],
    ["report.pdf", "application/pdf", "iframe"],
  ]) {
    await render(file(path, mime), false, path);
    const original = host.querySelector(selector)!.getAttribute("src");
    await act(async () => host.querySelector<HTMLButtonElement>('[title="Reload file"]')!.click());
    const updated = host.querySelector(selector)!.getAttribute("src");
    expect(updated, path).not.toBe(original);
    expect(new URL(updated!, location.href).searchParams.get("reload"), path).toBe("1");
  }
});
