// @vitest-environment happy-dom
import { readFile } from "node:fs/promises";
import { fileURLToPath, URL as NodeURL } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "@ui-sdk/react/button";
import postcss from "postcss";
import { preprocessCSS, resolveConfig } from "vite-plus";
import { expect, it } from "vite-plus/test";

it("builds the SDK button defaults above Tailwind base and below utilities", async () => {
  const entry = fileURLToPath(new NodeURL("../index.css", import.meta.url));
  const root = fileURLToPath(new NodeURL("../..", import.meta.url));
  const config = await resolveConfig({ root, logLevel: "silent" }, "build");
  const compiled = await preprocessCSS(await readFile(entry, "utf8"), entry, config);
  const sheet = postcss.parse(compiled.code);
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<Button>Check address</Button>);
  const sdkButton = host.querySelector("button")!;
  const plainButton = document.createElement("button");
  const slot = `[data-slot="${sdkButton.dataset.slot}"]`;
  const order = new Set<string>();
  const sdkDisplay: string[] = [];
  sheet.walkAtRules("layer", (layer) => {
    if (layer.parent !== sheet) return;
    for (const name of postcss.list.comma(layer.params)) order.add(name);
    if (layer.params !== "components") return;
    layer.walkDecls("display", (decl) => {
      const rule = decl.parent;
      if (rule?.type !== "rule" || !rule.selector.includes(slot)) return;
      const selector = rule.selector.replace(/\s+/g, " ");
      if (sdkButton.matches(selector) && !plainButton.matches(selector)) {
        sdkDisplay.push(decl.value);
      }
    });
  });
  expect(
    [...order].filter((layer) => ["ui-sdk", "base", "components", "utilities"].includes(layer)),
  ).toEqual(["ui-sdk", "base", "components", "utilities"]);
  expect(sdkDisplay).toContain("inline-flex");
});
