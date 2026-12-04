import MarkdownIt from "markdown-it";
import { expect, it } from "vite-plus/test";
import { markdownMentions } from "./markdownMentions";
import { markdownPaths } from "./markdownPaths";

const md = new MarkdownIt({ html: false, linkify: true }).use(markdownMentions).use(markdownPaths);

it("escapes path attributes and text", () => {
  const html = md.render("`docs/a&b.md`", { pathRoot: "/repo" });
  expect(html).toContain('data-message-path="docs/a&amp;b.md"');
  expect(html).toContain("docs/a&amp;b.md</span>");
});
