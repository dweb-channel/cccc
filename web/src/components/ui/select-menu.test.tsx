// @vitest-environment happy-dom
import { act, useState } from "react";
import { settle } from "@ui-sdk/core/testing";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { SelectMenu } from "./select-menu";

const options = Array.from({ length: 40 }, (_, index) => ({
  value: `actor-${index}`,
  label: index === 39 ? "Team" : `Actor ${index}`,
}));

let host: HTMLDivElement;
let root: Root;

function Harness() {
  const [value, setValue] = useState(options[0].value);
  return <SelectMenu value={value} options={options} onChange={setValue} ariaLabel="Sender" />;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("preserves focus in a reopened menu when the preceding close finishes later", async () => {
  const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
  act(() => trigger.click());
  const last = document.querySelector<HTMLElement>('[role="option"]:last-child')!;
  act(() => last.click());
  expect(trigger.dataset.value).toBe("actor-39");

  act(() => trigger.click());
  const selected = document.querySelector<HTMLButtonElement>(
    '[role="option"][aria-selected="true"]',
  )!;
  await act(settle);
  expect(document.activeElement).toBe(selected);

  act(() => selected.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
  expect((document.activeElement as HTMLElement).dataset.value).toBe("actor-0");
});

it("finds choices by prefix and lets Tab continue native focus traversal", async () => {
  const trigger = host.querySelector<HTMLButtonElement>("button")!;
  trigger.focus();
  act(() =>
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "t", bubbles: true, cancelable: true }),
    ),
  );
  expect(trigger.textContent).toContain("Team");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger);
  act(() => trigger.click());
  await act(settle);
  const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
  await act(async () => document.activeElement!.dispatchEvent(tab));
  await act(settle);
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(tab.defaultPrevented).toBe(false);
});
