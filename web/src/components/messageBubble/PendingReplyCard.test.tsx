// @vitest-environment happy-dom
import { act, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { PendingReplyCard } from "./PendingReplyCard";
import type { ReplyDraft } from "../../features/pendingReplies/types";
import { PendingReplyEditingContext } from "./PendingReplyEditingContext";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { reason?: string; choice?: string }) =>
      values?.reason
        ? `${key}: ${values.reason}`
        : values?.choice
          ? `${key}: ${values.choice}`
          : key,
  }),
}));

type Props = Omit<ComponentProps<typeof PendingReplyCard>, "draft" | "onDraftChange"> & {
  show?: boolean;
  onEditingChange?: (editorId: string, focused: boolean) => void;
};

const question = {
  options: [
    { id: "first", label: "First", consequence: "Fast" },
    { id: "second", label: "Second", consequence: "More work" },
  ],
  recommended: { option_id: "first", reason: "It is ready" },
};

function Harness({ show = true, onEditingChange, ...props }: Props) {
  const [draft, setDraft] = useState<ReplyDraft>({ selection: null, text: "" });
  return (
    <PendingReplyEditingContext.Provider value={onEditingChange}>
      {show ? <PendingReplyCard {...props} draft={draft} onDraftChange={setDraft} /> : null}
    </PendingReplyEditingContext.Provider>
  );
}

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
});
const render = (props: Props) => act(async () => root.render(<Harness {...props} />));
const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const radios = () => [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
const changeText = async (value: string) => {
  const input = host.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("sends the Other answer with Ctrl+Enter or ⌘+Enter, not while an input method composes", async () => {
  const onSubmit = vi.fn();
  await render({ question, state: "pending", onSubmit });
  await act(async () => radios()[2]!.click());
  const press = (init: KeyboardEventInit) =>
    act(async () => {
      host
        .querySelector("textarea")!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
        );
    });
  await press({ ctrlKey: true });
  expect(onSubmit).not.toHaveBeenCalled();
  await changeText("見送り");
  await press({});
  await press({ ctrlKey: true, isComposing: true });
  // Safari can report an input method's confirming Enter by keyCode 229 alone.
  await press({ ctrlKey: true, keyCode: 229 } as KeyboardEventInit);
  expect(onSubmit).not.toHaveBeenCalled();
  await press({ ctrlKey: true });
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ kind: "other", text: "見送り" });
  await press({ metaKey: true });
  expect(onSubmit).toHaveBeenCalledTimes(2);
});

it("does not offer a second submission while sending or after closure", async () => {
  const onSubmit = vi.fn();
  await render({ question, state: "pending", onSubmit });
  await act(async () => radios()[0]!.click());
  await render({ question, state: "pending", sending: true, onSubmit });
  expect(submit().disabled).toBe(true);
  expect(radios().every((radio) => radio.disabled)).toBe(true);

  for (const state of ["answered", "withdrawn", "unavailable", "unknown", "unsupported"] as const) {
    await render({ question, state, onSubmit });
    expect(host.querySelector('button[type="submit"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe(`pendingReply.${state}`);
  }
  await render({ question, state: "pending", readOnly: true, onSubmit });
  expect(host.textContent).toBe("");
  expect(onSubmit).not.toHaveBeenCalled();
});

it("grows the answer box with its text and fits it again when the box gets narrower", async () => {
  const observers: Array<() => void> = [];
  class ResizeObserverStub {
    constructor(callback: () => void) {
      observers.push(callback);
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  let natural = 60;
  let width = 300;
  const scrollHeight = vi
    .spyOn(HTMLTextAreaElement.prototype, "scrollHeight", "get")
    .mockImplementation(() => natural);
  const clientWidth = vi
    .spyOn(HTMLTextAreaElement.prototype, "clientWidth", "get")
    .mockImplementation(() => width);
  try {
    await render({ question: { options: [] }, state: "pending", onSubmit: vi.fn() });
    const box = host.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(box.style.height).toBe("60px");
    natural = 140;
    await changeText("a long answer that wraps onto several lines");
    expect(box.style.height).toBe("140px");
    // The same text wraps onto more lines in a narrower box (a turned phone).
    natural = 200;
    width = 240;
    await act(async () => observers.forEach((notify) => notify()));
    expect(box.style.height).toBe("200px");
    // Its own height change does not count as a width change.
    natural = 260;
    await act(async () => observers.forEach((notify) => notify()));
    expect(box.style.height).toBe("200px");
  } finally {
    scrollHeight.mockRestore();
    clientWidth.mockRestore();
    vi.unstubAllGlobals();
  }
});
