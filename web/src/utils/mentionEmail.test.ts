import { expect, it } from "vite-plus/test";
import { isEmailAt } from "./mentionEmail";

const addresses = [
  "cafe\u0301@example.com",
  "名字@exem\u0301ple.com",
  "名字@例子.中国",
  "名字@example.com",
  "alice+tag@example.com.",
  "(名字@例子.中国)。",
  "alice@example.xn--fiqs8s",
  "名字@sub.example.co.jp",
  "名字@例子123.中国",
  "名字@例子-123.中国",
  "alice@abc中文.com",
];

const otherTokens = [
  "@worker",
  "请@worker",
  "请@worker-1",
  "请@codex-1看一下README.md",
  "请@codex-1看一下。README.md",
  "user@localhost",
  "#group",
  "@.com",
];

it("recognizes the complete dotted addresses across Unicode, punctuation and mention boundaries", () => {
  const cases = [
    ...addresses.map((text) => ({ text, expected: true })),
    ...otherTokens.map((text) => ({ text, expected: false })),
  ];
  const misclassified = cases.filter(
    ({ text, expected }) => isEmailAt(text, text.indexOf("@")) !== expected,
  );
  expect(misclassified).toEqual([]);
});
