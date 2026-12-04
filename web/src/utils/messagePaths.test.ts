import { expect, it } from "vite-plus/test";
import {
  findMessageInlinePathRanges,
  findMessagePathRanges,
  messageHrefPath,
} from "./messagePaths";

it("leaves a Windows network path as text in a POSIX workspace", () => {
  const text = String.raw`电脑上直接打开：\\wsl.localhost\Ubuntu-24.04\home\dodd\dev\maniau.local\video-prep-20261107\to-maker\全片-v8c.mp4`;
  expect(findMessagePathRanges(text, "/home/dodd/dev/maniau")).toEqual([]);
});

it("accepts Windows separators only for a Windows workspace", () => {
  const text = "C:\\Repo\\src\\main.rs:12 src\\other.ts";
  expect(findMessagePathRanges(text, "C:\\repo").map((range) => range.path)).toEqual([
    "src/main.rs",
    "src/other.ts",
  ]);
  expect(findMessagePathRanges(text, "/repo")).toEqual([]);
});

it("does not turn an absolute path split by spaces into a relative file", () => {
  expect(findMessagePathRanges("C:\\Other Root\\docs\\a.md", "C:\\Repo")).toEqual([]);
  expect(
    findMessagePathRanges("看 /other root/docs/a.md，然后 docs/ok.md", "/repo").map(
      (item) => item.path,
    ),
  ).toEqual(["docs/ok.md"]);
  expect(findMessagePathRanges("~/home folder/docs/a.md", "/repo")).toEqual([]);
  expect(
    findMessagePathRanges("~/.cccc/a.md docs/readme.md", "/repo").map((item) => item.path),
  ).toEqual(["docs/readme.md"]);
});

it("keeps spaces in an inline-code path without swallowing separate paths or prose", () => {
  const text = "C:\\Program Files\\repo\\notes\\my report.md:7";
  expect(findMessageInlinePathRanges(text, "C:\\Program Files\\repo")).toEqual([
    { start: 0, end: text.length - 2, path: "notes/my report.md" },
  ]);
  expect(
    findMessageInlinePathRanges("docs/a.md docs/b.md", "/repo").map((item) => item.path),
  ).toEqual(["docs/a.md", "docs/b.md"]);
  expect(findMessageInlinePathRanges("read docs/a.md", "/repo").map((item) => item.path)).toEqual([
    "docs/a.md",
  ]);
  expect(findMessageInlinePathRanges("docs/说明 一.md:9", "/repo")).toEqual([
    { start: 0, end: "docs/说明 一.md".length, path: "docs/说明 一.md" },
  ]);
  expect(
    findMessageInlinePathRanges("C:\\Other Root\\docs\\a.md", "C:\\Program Files\\repo"),
  ).toEqual([]);
  expect(findMessageInlinePathRanges("/other root/docs/a.md", "/repo")).toEqual([]);
});

it("leaves every other link target alone", () => {
  for (const href of [
    "https://example.test/a.md",
    "//example.test/a.md",
    "#intro",
    "mailto:a@example.test",
    "javascript:alert(1)//a.md",
    "/other/a.md",
    "../a.md",
    "~/.cccc/a.md",
    "docs/data.exe",
    "docs/%E0%A4%A.md",
  ])
    expect(messageHrefPath(href, "/repo")).toBeNull();
  expect(messageHrefPath("docs/a.md", "")).toBeNull();
});
