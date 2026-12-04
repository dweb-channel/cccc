// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { LedgerEvent } from "../types";
import type { VirtualMessageListProps } from "./virtualMessageList/types";
import { VirtualMessageList } from "./VirtualMessageList";

// The opening place, bottom follow and anchor restoration run for real here; only rendering
// and unrelated follow hooks are stubbed.
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const { virtualizerCalls, scrollToBottom } = vi.hoisted(() => ({
  virtualizerCalls: [] as boolean[],
  scrollToBottom: vi.fn(),
}));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (options: { enabled: boolean }) => {
    virtualizerCalls.push(options.enabled);
    return {
      getVirtualItems: () => [],
      getTotalSize: () => 0,
      measureElement: () => {},
      scrollToIndex: () => {},
      scrollToOffset: () => {},
    };
  },
}));
vi.mock("./virtualMessageList/useVirtualMessageMetadata", () => ({
  useVirtualMessageMetadata: () => ({
    messageTextById: new Map(),
    agentStateById: new Map(),
    actorById: new Map(),
    displayNameMap: new Map(),
  }),
}));
vi.mock("./virtualMessageList/MessageRows", () => ({
  MessageRows: ({
    messages,
    contentRef,
    effectiveHighlightEventId,
  }: {
    messages: LedgerEvent[];
    contentRef: React.Ref<HTMLDivElement>;
    effectiveHighlightEventId?: string;
  }) => (
    <div ref={contentRef}>
      {messages.map((message) => (
        <div
          key={String(message.id)}
          data-message-row="true"
          data-message-id={String(message.id)}
          data-highlighted={effectiveHighlightEventId === message.id || undefined}
        />
      ))}
    </div>
  ),
}));
vi.mock("./virtualMessageList/useBottomScrollController", () => ({
  useBottomScrollController: () => ({ activeRequestRef: { current: null }, scrollToBottom }),
}));
vi.mock("./virtualMessageList/useMessageTailAutoFollow", () => ({
  useMessageTailAutoFollow: () => {},
}));
vi.mock("./virtualMessageList/useViewChangeAutoFollow", () => ({
  useViewChangeAutoFollow: () => {},
}));
vi.mock("./virtualMessageList/useSendScrollRequestLifecycle", () => ({
  useSendScrollRequestLifecycle: () => {},
}));
vi.mock("./virtualMessageList/useReplyTargetNavigation", () => ({
  useReplyTargetNavigation: () => ({
    replyJumpHighlightId: "",
    replyJumpNotice: "",
    openReplyTarget: () => {},
  }),
}));

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}
let host: HTMLDivElement;
let root: Root;
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
const restores: Array<() => void> = [];

function flushFrames() {
  const due = [...frames.values()];
  frames.clear();
  for (const frame of due) frame(performance.now());
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((frame) => {
    frames.set(nextFrame, frame);
    return nextFrame++;
  });
  const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  // A list taller than its view, read at the top: away from the bottom.
  const scroll = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1000);
  const client = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  restores.push(...[request, cancel, scroll, client].map((spy) => () => spy.mockRestore()));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  frames.clear();
  virtualizerCalls.length = 0;
  for (const restore of restores.splice(0)) restore();
  vi.unstubAllGlobals();
});

const props = (): VirtualMessageListProps => ({
  messages: ["m1", "m2"].map((id) => ({
    id,
    kind: "chat.message",
    by: "agent",
    data: { text: id },
  })),
  actors: [],
  agentStates: [],
  taskById: new Map(),
  isDark: false,
  groupId: "g1",
  groupLabelById: {},
  viewKey: "g1:live:all:[]",
  initialScrollAnchorId: "m1",
  initialScrollAnchorOffsetPx: 40,
  highlightInitialScrollAnchor: true,
  onReply: vi.fn(),
  onShowRecipients: vi.fn(),
  showScrollButton: false,
  onScrollButtonClick: vi.fn(),
  chatUnreadCount: 0,
});
const anchorMarked = () =>
  host.querySelector('[data-message-id="m1"]')!.hasAttribute("data-highlighted");

it("opens on its place although the list scrolls itself before that frame", async () => {
  await act(async () => root.render(<VirtualMessageList {...props()} />));
  // As when the virtualizer applies its initial offset: a scroll away from the bottom cancels
  // pending bottom scrolls, which must not take the opening place with them.
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  await act(async () => log.dispatchEvent(new Event("scroll")));
  await act(async () => flushFrames());
  expect(anchorMarked()).toBe(true);

  await act(async () =>
    root.render(
      <VirtualMessageList key="replacement" {...props()} groupId="g2" viewKey="g2:live:all:[]" />,
    ),
  );
  expect(frames.size).toBeGreaterThan(0);
  await act(async () => root.render(null));
  expect(frames.size).toBe(0);
});

it("follows dock changes only after a detached reader returns to latest", async () => {
  const values = { ...props(), initialScrollAnchorId: undefined, showScrollButton: true };
  const resizeDock = async (bottomInsetPx: number) => {
    await act(async () =>
      root.render(<VirtualMessageList {...values} bottomInsetPx={bottomInsetPx} />),
    );
    await act(async () => {
      flushFrames();
      flushFrames();
    });
  };
  await resizeDock(54);
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  await act(async () => {
    log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -20 }));
    log.scrollTop = 300;
    log.dispatchEvent(new Event("scroll"));
    flushFrames();
  });
  scrollToBottom.mockClear();
  await resizeDock(78);
  expect(scrollToBottom).not.toHaveBeenCalled();
  await resizeDock(54);
  const latest = host.querySelector<HTMLButtonElement>("[data-scroll-latest]")!;
  await act(async () => latest.click());
  log.scrollTop = 600;
  scrollToBottom.mockClear();
  await resizeDock(78);
  expect(scrollToBottom).toHaveBeenCalledTimes(1);
});

it("does not move a reader from a context after they have begun scrolling", async () => {
  const onContextReady = vi.fn();
  const values = {
    ...props(),
    initialScrollTargetId: "m1",
    initialScrollAnchorId: undefined,
    onContextReady,
  };
  await act(async () => root.render(<VirtualMessageList {...values} />));
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  log.getBoundingClientRect = () => ({ top: 0, bottom: 400 }) as DOMRect;
  const target = host.querySelector<HTMLElement>('[data-message-id="m1"]')!;
  target.getBoundingClientRect = () => ({ top: 10, bottom: 60 }) as DOMRect;
  await act(async () => log.dispatchEvent(new Event("wheel")));
  await act(async () => {
    flushFrames();
    flushFrames();
    flushFrames();
  });
  expect(onContextReady).not.toHaveBeenCalled();
});

it("ignores programmatic scrolling and consumes one downward intent per context page", async () => {
  const onReachedContextEnd = vi.fn<() => boolean | void>();
  const values = {
    ...props(),
    initialScrollTargetId: "m1",
    initialScrollAnchorId: undefined,
    onReachedContextEnd,
  };
  await act(async () => root.render(<VirtualMessageList {...values} />));
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  log.getBoundingClientRect = () => ({ top: 0, bottom: 400 }) as DOMRect;
  const last = host.querySelector<HTMLElement>('[data-message-id="m2"]')!;
  last.getBoundingClientRect = () =>
    ({ top: 900 - log.scrollTop, bottom: 950 - log.scrollTop }) as DOMRect;
  await act(async () => {
    flushFrames();
    flushFrames();
    flushFrames();
  });
  // A programmatic scroll must not leave the window.
  log.scrollTop = 600;
  await act(async () => log.dispatchEvent(new Event("scroll")));
  await act(async () => flushFrames());
  expect(onReachedContextEnd).not.toHaveBeenCalled();
  log.scrollTop = 400;
  await act(async () => log.dispatchEvent(new Event("scroll")));
  await act(async () => flushFrames());
  // A real scroll intent followed by moving down to the end may leave it.
  await act(async () => log.dispatchEvent(new Event("wheel")));
  log.scrollTop = 600;
  await act(async () => log.dispatchEvent(new Event("scroll")));
  expect(onReachedContextEnd).toHaveBeenCalledWith(false, true);
  onReachedContextEnd.mockClear();
  onReachedContextEnd.mockReturnValue(true);
  log.scrollTop = 400;
  await act(async () => log.dispatchEvent(new Event("wheel")));
  log.scrollTop = 500;
  await act(async () => log.dispatchEvent(new Event("scroll")));
  log.scrollTop = 600;
  await act(async () => {
    log.dispatchEvent(new Event("scroll"));
    flushFrames();
    flushFrames();
  });
  expect(onReachedContextEnd).toHaveBeenCalledTimes(1);
});

it("starts following after a live target opens at the bottom without a scroll event", async () => {
  const onScrollChange = vi.fn();
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(400);
  const values = { ...props(), liveJumpActive: true, onScrollChange };
  await act(async () => root.render(<VirtualMessageList {...values} />));
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  log.getBoundingClientRect = () => ({ top: 0, bottom: 400 }) as DOMRect;
  const last = host.querySelector<HTMLElement>('[data-message-id="m2"]')!;
  last.getBoundingClientRect = () => ({ top: 300, bottom: 350 }) as DOMRect;
  await act(async () => {
    flushFrames();
    flushFrames();
    flushFrames();
  });
  expect(onScrollChange).toHaveBeenCalledWith(true);
});

it.each([
  { length: "tall", short: false, gestures: ["wheel", "End"] },
  { length: "short", short: true, gestures: ["wheel", "End", "touch"] },
] as const)(
  "continues a $length context for each gesture at the bottom without a scroll event",
  async ({ short, gestures }) => {
    if (short) vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(400);
    const onReachedContextEnd = vi.fn(() => true);
    const values = {
      ...props(),
      contextWindow: short || undefined,
      initialScrollTargetId: "m1",
      initialScrollAnchorId: undefined,
      onReachedContextEnd,
    };
    await act(async () => root.render(<VirtualMessageList {...values} />));
    const log = host.querySelector<HTMLElement>('[role="log"]')!;
    log.getBoundingClientRect = () => ({ top: 0, bottom: 400 }) as DOMRect;
    for (const [id, top] of [
      ["m1", 100],
      ["m2", 300],
    ] as const) {
      host.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!.getBoundingClientRect = () =>
        ({ top, bottom: top + 50 }) as DOMRect;
    }
    const continueUsing = async (gesture: "wheel" | "End" | "touch") => {
      onReachedContextEnd.mockClear();
      await act(async () => {
        if (gesture === "wheel")
          log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 }));
        else if (gesture === "End")
          log.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "End" }));
        else {
          for (const [type, y] of [
            ["touchstart", 200],
            ["touchmove", 150],
          ] as const) {
            const event = new Event(type, { bubbles: true });
            Object.defineProperty(event, "touches", { value: [{ clientY: y }] });
            log.dispatchEvent(event);
          }
        }
      });
      expect(onReachedContextEnd, gesture).toHaveBeenCalledWith(false, true);
    };
    await act(async () => {
      flushFrames();
      flushFrames();
    });
    if (!short) log.scrollTop = 600;
    for (const gesture of gestures) await continueUsing(gesture);
  },
);

it("does not continue the context for a wheel consumed by a nested scroller", async () => {
  const onReachedContextEnd = vi.fn(() => true);
  await act(async () =>
    root.render(<VirtualMessageList {...props()} onReachedContextEnd={onReachedContextEnd} />),
  );
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  log.getBoundingClientRect = () => ({ top: 0, bottom: 400 }) as DOMRect;
  const last = host.querySelector<HTMLElement>('[data-message-id="m2"]')!;
  last.getBoundingClientRect = () => ({ top: 300, bottom: 350 }) as DOMRect;
  await act(async () => {
    flushFrames();
    flushFrames();
  });
  onReachedContextEnd.mockClear();
  const inner = document.createElement("div");
  inner.style.overflowY = "auto";
  Object.defineProperty(inner, "scrollHeight", { value: 1000 });
  Object.defineProperty(inner, "clientHeight", { value: 200 });
  log.append(inner);
  log.scrollTop = 600;
  await act(async () =>
    inner.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 })),
  );
  expect(onReachedContextEnd).not.toHaveBeenCalled();
  await act(async () => log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 })));
  expect(onReachedContextEnd).toHaveBeenCalledWith(false, true);
});

it("cancels a pending live handoff on upward input and delivers a fresh handoff at the end", async () => {
  const beforeTail = vi.fn(() => false);
  const whileAway = vi.fn(() => false);
  const atTail = vi.fn(() => false);
  const values = {
    ...props(),
    contextWindow: true,
    initialScrollTargetId: "m1",
    initialScrollAnchorId: undefined,
  };
  await act(async () =>
    root.render(<VirtualMessageList {...values} onReachedContextEnd={beforeTail} />),
  );
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  log.getBoundingClientRect = () => ({ top: 0, bottom: 400 }) as DOMRect;
  const last = host.querySelector<HTMLElement>('[data-message-id="m2"]')!;
  last.getBoundingClientRect = () => ({ top: 300, bottom: 350 }) as DOMRect;
  await act(async () => {
    flushFrames();
    flushFrames();
  });
  log.scrollTop = 600;
  await act(async () => log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 })));
  expect(beforeTail).toHaveBeenCalledWith(false, true);
  await act(async () => log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -40 })));
  await act(async () =>
    root.render(<VirtualMessageList {...values} onReachedContextEnd={whileAway} />),
  );
  expect(whileAway).not.toHaveBeenCalled();
  await act(async () => log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 40 })));
  expect(whileAway).toHaveBeenCalledWith(false, true);
  await act(async () =>
    root.render(<VirtualMessageList {...values} onReachedContextEnd={atTail} />),
  );
  expect(atTail).toHaveBeenCalledWith(false, true);
});

it("keeps a detached reader's place when the live list becomes virtualized", async () => {
  const messages = Array.from({ length: 79 }, (_, index) => ({
    id: `m${index}`,
    kind: "chat.message",
    by: "agent",
    data: { text: `message ${index}` },
  }));
  const values = { ...props(), messages, initialScrollAnchorId: undefined };
  await act(async () => root.render(<VirtualMessageList {...values} />));
  const log = host.querySelector<HTMLElement>('[role="log"]')!;
  log.getBoundingClientRect = () => ({ top: 0, bottom: 400 }) as DOMRect;
  let rowTop = 100;
  const anchor = host.querySelector<HTMLElement>('[data-message-id="m1"]')!;
  anchor.getBoundingClientRect = () =>
    ({
      top: rowTop - (log.scrollTop - 400),
      bottom: rowTop - (log.scrollTop - 400) + 50,
    }) as DOMRect;
  await act(async () => {
    flushFrames();
    flushFrames();
  });
  log.scrollTop = 400;
  await act(async () => {
    log.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -20 }));
    log.dispatchEvent(new Event("scroll"));
    flushFrames();
  });
  rowTop = 160;
  await act(async () =>
    root.render(
      <VirtualMessageList
        {...values}
        messages={[
          ...messages,
          { id: "m79", kind: "chat.message", by: "agent", data: { text: "new" } },
        ]}
      />,
    ),
  );
  await act(async () => {
    flushFrames();
    flushFrames();
  });
  expect(log.scrollTop).toBe(460);
});
