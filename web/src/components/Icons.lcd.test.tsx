// @vitest-environment happy-dom
import { Archive, LayoutGrid, MessageSquare, Search } from "lucide-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { ReactElement } from "react";
import * as Icons from "./Icons";
import {
  ConnectMonitorIcon,
  GroupArchiveIcon,
  LcdIcon,
  SearchIcon,
  WorkGridIcon,
  WorkMessagesIcon,
} from "./Icons";

function svg(markup: string) {
  const host = document.createElement("div");
  host.innerHTML = markup;
  const node = host.querySelector("svg");
  if (!node) throw new Error("Expected an SVG");
  return node;
}

describe("LCD icon adaptation", () => {
  it("preserves accessibility attributes and explicit children", () => {
    for (const a11yProps of [
      { "aria-label": "Search messages" },
      { "aria-hidden": false },
      { role: "img" },
      { title: "Search messages" },
    ]) {
      const original = svg(
        renderToStaticMarkup(
          <Search size={18} strokeWidth={1.5} absoluteStrokeWidth {...a11yProps} />,
        ),
      );
      const adapted = svg(renderToStaticMarkup(<SearchIcon {...a11yProps} />));
      for (const name of ["aria-hidden", "aria-label", "role", "title"]) {
        expect(adapted.getAttribute(name)).toBe(original.getAttribute(name));
      }
    }

    const custom = svg(
      renderToStaticMarkup(
        <LcdIcon icon={Search} glyph="search">
          <title>Find</title>
          <path data-extra="" d="M1 1h2" />
        </LcdIcon>,
      ),
    );
    expect(custom.getAttribute("aria-hidden")).toBeNull();
    expect(custom.querySelector("title")?.textContent).toBe("Find");
    expect(custom.querySelector("[data-extra]")).not.toBeNull();
    expect(custom.querySelector("[data-lcd-glyph]")).toBeNull();

    {
      const props = { size: 13, strokeWidth: 1.25, className: "hidden @min-[480px]/header:block" };
      const original = svg(renderToStaticMarkup(<Search absoluteStrokeWidth {...props} />));
      const adapted = svg(renderToStaticMarkup(<SearchIcon {...props} />));
      for (const name of ["width", "height", "viewBox", "class", "stroke-width", "aria-hidden"]) {
        expect(adapted.getAttribute(name)).toBe(original.getAttribute(name));
      }
      expect(adapted.querySelectorAll("svg")).toHaveLength(0);
      expect(adapted.querySelectorAll(":scope > [data-lcd-glyph]")).toHaveLength(1);
      expect(adapted.querySelectorAll(":scope > path, :scope > circle")).toHaveLength(
        original.querySelectorAll(":scope > path, :scope > circle").length,
      );
    }

    const connect = svg(renderToStaticMarkup(<ConnectMonitorIcon size={16} />));
    expect(connect.getAttribute("width")).toBe("16");
    expect(connect.getAttribute("stroke-width")).toBe("2");
    expect(connect.getAttribute("aria-hidden")).toBe("true");

    for (const [classicEl, adaptedEl] of [
      [<MessageSquare key="m" size={17} />, <WorkMessagesIcon key="wm" size={17} />],
      [<LayoutGrid key="g" size={17} />, <WorkGridIcon key="wg" size={17} />],
      [<Archive key="a" size={15} />, <GroupArchiveIcon key="ga" size={15} />],
    ]) {
      const before = svg(renderToStaticMarkup(classicEl));
      const after = svg(renderToStaticMarkup(adaptedEl));
      for (const name of ["width", "height", "viewBox", "class", "stroke-width", "aria-hidden"]) {
        expect(after.getAttribute(name)).toBe(before.getAttribute(name));
      }
      expect(after.querySelector(":scope > [data-lcd-glyph]")).not.toBeNull();
    }
  });

  it("gives every exported icon a pixel glyph", () => {
    const missing = Object.entries(Icons).flatMap(([name, Icon]) => {
      if (name === "LcdIcon") return [];
      const Component = Icon as (props: object) => ReactElement;
      const adapted = svg(renderToStaticMarkup(<Component />));
      return adapted.querySelectorAll(":scope > [data-lcd-glyph]").length === 1 ? [] : [name];
    });
    expect(missing).toEqual([]);
  });
});
