// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { GroupCombobox } from "./GroupCombobox";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function Fixture({
  searchable = false,
  emptyFirst = false,
}: {
  searchable?: boolean;
  emptyFirst?: boolean;
}) {
  const [value, setValue] = useState(emptyFirst ? "" : "first");
  return (
    <GroupCombobox
      items={[
        { value: emptyFirst ? "" : "first", label: "First" },
        { value: "second-key", label: "Second" },
      ]}
      value={value}
      onChange={setValue}
      placeholder="Choose"
      searchPlaceholder="Search"
      emptyText="No matches"
      ariaLabel="Test choice"
      searchable={searchable}
    />
  );
}

async function open(searchable = false, emptyFirst = false) {
  await act(async () => root.render(<Fixture searchable={searchable} emptyFirst={emptyFirst} />));
  const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]')!;
  trigger.focus();
  await act(async () => trigger.click());
  // Radix moves focus after its popover has mounted.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  return trigger;
}

it("still accepts a mouse choice in a non-searchable list", async () => {
  const trigger = await open();
  const second = [...document.querySelectorAll<HTMLElement>("[cmdk-item]")].find(
    (item) => item.textContent === "Second",
  )!;
  await act(async () => second.click());
  expect(trigger.textContent).toBe("Second");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});
