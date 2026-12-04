import MarkdownIt from "markdown-it";
import { expect, it } from "vite-plus/test";
import { markdownMentions } from "./markdownMentions";

const md = new MarkdownIt({ html: false, linkify: true, typographer: true, breaks: true }).use(
  markdownMentions,
);
const mentionTokens = [{ text: "@claude-1", accent: 3 }, { text: "#Target Repo" }];

it("marks the known references in text", () => {
  expect(md.render("Ask **@claude-1** about #Target Repo.", { mentionTokens })).toBe(
    '<p>Ask <strong><span data-message-mention="agent" data-mention-accent="3">@claude-1</span>' +
      "</strong> about " +
      '<span data-message-mention="group">#Target Repo</span>.</p>\n',
  );
});

it("keeps Chinese punctuation and following mentions outside automatically detected links", () => {
  const html = md.render("# 标题\n\nhttps://example.test/report.pdf。@claude-1", { mentionTokens });
  expect(html).toContain(
    '<a href="https://example.test/report.pdf">https://example.test/report.pdf</a>。',
  );
  expect(html).toContain(
    '<span data-message-mention="agent" data-mention-accent="3">@claude-1</span>',
  );
});

it("leaves file names as text while retaining explicit links and email", () => {
  const html = md.render(
    "AGENTS.md build.rs main.py claude@example.com www.example.com https://example.com/a.md",
  );
  expect(html).toContain("AGENTS.md build.rs main.py");
  expect(html).not.toContain('href="http://AGENTS.md"');
  expect(html).not.toContain('href="http://build.rs"');
  expect(html).toContain('href="mailto:claude@example.com"');
  expect(html).toContain('href="http://www.example.com"');
  expect(html).toContain('href="https://example.com/a.md"');
});
