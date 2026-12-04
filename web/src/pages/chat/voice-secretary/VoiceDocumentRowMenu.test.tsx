// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { TFunction } from "i18next";
import { VoiceDocumentRowMenu } from "./VoiceDocumentRowMenu";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const t = ((_key: string, options: { defaultValue: string }) => options.defaultValue) as TFunction;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("supports keyboard opening and disables mutations while busy", async () => {
  const onDelete = vi.fn();
  await act(async () =>
    root.render(
      <VoiceDocumentRowMenu
        title="busy"
        disabled
        t={t}
        onSelect={vi.fn()}
        onArchive={vi.fn()}
        onDelete={onDelete}
      >
        <button>busy</button>
      </VoiceDocumentRowMenu>,
    ),
  );
  await act(async () => {
    host
      .querySelector("button")!
      .dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "F10",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
  });
  const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  expect(items).toHaveLength(3);
  expect(items.every((item) => item.disabled)).toBe(true);
  await act(async () => items[2].click());
  expect(onDelete).not.toHaveBeenCalled();
});
