import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";

import { MessageMentionText } from "./MessageMentionText";

it("leaves adjacent CJK prose intact and gives an overlapping path priority", () => {
  const text = "路径：docs/notes.md的第三节，@claude-1.config/a.md @claude-1";
  const markup = renderToStaticMarkup(
    <MessageMentionText
      text={text}
      mentionTokens={[{ text: "@claude-1", accent: 5 }]}
      pathRoot="/repo"
    />,
  );
  expect(markup).toContain('data-message-path="docs/notes.md"');
  expect(markup).toContain("docs/notes.md</span>的第三节");
  expect(markup).toContain('data-message-path="@claude-1.config/a.md"');
  expect(markup).toContain("@claude-1.config/a.md</span>");
  expect(markup.match(/data-message-mention=/g)).toHaveLength(1);
});
