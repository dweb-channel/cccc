// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { ChetComposer } from "./ChetComposer";
import { setComposerSendKey } from "../../stores/composerSendKey";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setComposerSendKey("mod_enter");
});

const render = (onSend: () => void) =>
  act(async () =>
    root.render(
      <ChetComposer
        draft="Draft"
        storageAvailable={true}
        problem={null}
        duplicateRisk={false}
        onText={() => undefined}
        onSend={onSend}
        onDismissProblem={() => undefined}
        onReviewRecovery={() => undefined}
      />,
    ),
  );

const press = (init: KeyboardEventInit) =>
  act(async () => {
    host
      .querySelector("textarea")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
      );
  });

it("enter preference: bare Enter sends, Shift+Enter and Alt+Enter do not", async () => {
  setComposerSendKey("enter");
  const onSend = vi.fn();
  await render(onSend);
  await press({ shiftKey: true });
  await press({ altKey: true });
  expect(onSend).not.toHaveBeenCalled();
  await press({});
  expect(onSend).toHaveBeenCalledTimes(1);
});

it("applies the in-page value even when persisting to storage fails", async () => {
  const onSend = vi.fn();
  await render(onSend);
  const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  try {
    await act(async () => setComposerSendKey("enter"));
    await press({});
    expect(onSend).toHaveBeenCalledTimes(1);
  } finally {
    write.mockRestore();
  }
});

it("mirrors the preference in the textarea title", async () => {
  const onSend = vi.fn();
  await render(onSend);
  expect(host.querySelector("textarea")!.title).toBe("chet.composer.sendHint");
  await act(async () => root.unmount());
  setComposerSendKey("enter");
  root = createRoot(host);
  await render(onSend);
  expect(host.querySelector("textarea")!.title).toBe("chat:sendKeyEnter");
});
