// @vitest-environment happy-dom
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { Button } from "./button";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function childShapes(button: Element) {
  return Array.from(button.childNodes).map((node) =>
    node.nodeType === Node.TEXT_NODE ? `#text(${node.textContent})` : node.nodeName.toLowerCase(),
  );
}

describe("Button text runs", () => {
  it("keeps a whitespace-only run bare so it adds no flex item", async () => {
    await act(async () =>
      root.render(
        <Button>
          <svg data-icon="" /> <svg data-icon="" />
        </Button>,
      ),
    );
    expect(childShapes(host.querySelector("button")!)).toEqual(["svg", "#text( )", "svg"]);
  });
});
