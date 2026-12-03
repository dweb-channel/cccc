// @vitest-environment happy-dom
import { afterEach, expect, it } from "vite-plus/test";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL as NodeURL } from "node:url";

const css = readFileSync(fileURLToPath(new NodeURL("./chatMessage.css", import.meta.url)), "utf8");
const root = document.documentElement;
const previousStyle = root.getAttribute("data-ui-style");

afterEach(() => {
  document.body.innerHTML = "";
  if (previousStyle === null) root.removeAttribute("data-ui-style");
  else root.setAttribute("data-ui-style", previousStyle);
});

it("hugs the member list to its content under preview mode so dock plate blur does not span the whole row", () => {
  root.setAttribute("data-ui-style", "preview");
  document.body.innerHTML = `
    <div data-chat-member-dock>
      <div class="lcd-members" data-dock-plate></div>
    </div>
  `;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.append(style);
  try {
    const members = document.body.querySelector<HTMLElement>(
      "[data-chat-member-dock] .lcd-members",
    );
    expect(members).not.toBeNull();
    const computed = getComputedStyle(members!);
    expect(computed.width).toBe("fit-content");
    expect(computed.maxWidth).toBe("100%");
    expect(computed.getPropertyValue("margin-inline")).toBe("auto");
  } finally {
    style.remove();
  }
});
