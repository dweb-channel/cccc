// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { GraphicViewer } from "./GraphicViewer";
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe("static graphic navigation", () => {
  let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
  let resize: (width: number, height: number) => void;
  const svg = '<svg viewBox="0 0 12000 8000"></svg>';
  const region = () => host.querySelector<HTMLDivElement>('[role="region"]')!;
  const button = (name: string) =>
    host.querySelector<HTMLButtonElement>(`button[aria-label="graphicViewer.${name}"]`)!;
  const width = () =>
    Number.parseFloat(region().querySelector<HTMLElement>(".select-none")!.style.width);
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resize = (width, height) =>
            callback(
              [{ contentRect: { width, height } } as ResizeObserverEntry],
              this as unknown as ResizeObserver,
            );
        }
        observe() {
          resize(500, 400);
        }
        disconnect() {}
      },
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  it("leaves wheel scrolling native and uses explicit controls to zoom", async () => {
    await act(async () =>
      root.render(<GraphicViewer svg={svg} width={12000} height={8000} alt="Map" />),
    );
    const wheel = new WheelEvent("wheel", {
      deltaY: -80,
      clientX: 250,
      clientY: 200,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => region().dispatchEvent(wheel));
    expect(wheel.defaultPrevented).toBe(false);
    expect(width()).toBeCloseTo(468);
    await act(async () => button("in").click());
    expect(width()).toBeGreaterThan(468);
    await act(async () =>
      region().dispatchEvent(
        new KeyboardEvent("keydown", { key: "0", bubbles: true, cancelable: true }),
      ),
    );
    expect(width()).toBeCloseTo(468);
    const outside = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    host.dispatchEvent(outside);
    expect(outside.defaultPrevented).toBe(false);
  });
  it("keeps fit responsive when rapid opposing wheel input cancels out", async () => {
    await act(async () =>
      root.render(<GraphicViewer svg={svg} width={12000} height={8000} alt="Map" />),
    );
    await act(async () => {
      for (const deltaY of [-100, 100]) {
        const wheel = new WheelEvent("wheel", {
          deltaY,
          clientX: 250,
          clientY: 200,
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(wheel, "ctrlKey", { value: true });
        region().dispatchEvent(wheel);
      }
    });
    expect(width()).toBeCloseTo(468);
    await act(async () => resize(400, 400));
    expect(width()).toBeCloseTo(368);
  });
  it("toggles on a click, distinguishes a drag, and closes only an unmoved blank click", async () => {
    const close = vi.fn();
    await act(async () =>
      root.render(
        <GraphicViewer svg={svg} width={12000} height={8000} alt="Map" onBlankClick={close} />,
      ),
    );
    region().setPointerCapture = vi.fn();
    const image = region().querySelector<HTMLElement>("[data-graphic-image]")!;
    const pointer = (target: Element, type: string, x: number, y: number) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          pointerType: "mouse",
          button: 0,
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
        }),
      );
    await act(async () => {
      pointer(image, "pointerdown", 100, 100);
      pointer(region(), "pointerup", 100, 100);
    });
    expect(width()).toBe(12000);
    await act(async () => {
      pointer(image, "pointerdown", 100, 100);
      pointer(region(), "pointermove", 130, 100);
      pointer(region(), "pointerup", 130, 100);
      pointer(region(), "pointerdown", 40, 40);
      pointer(region(), "pointermove", 70, 40);
      pointer(region(), "pointerup", 70, 40);
    });
    expect(width()).toBe(12000);
    expect(close).not.toHaveBeenCalled();
    await act(async () => {
      pointer(region(), "pointerdown", 40, 40);
      pointer(region(), "pointerup", 40, 40);
    });
    // Keep the modal mounted through the browser's subsequent click; removing it at
    // pointerup can send a touch-generated click to a control below the modal.
    expect(close).not.toHaveBeenCalled();
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
    await act(async () => region().dispatchEvent(click));
    expect(close).toHaveBeenCalledOnce();
    expect(click.defaultPrevented).toBe(true);
  });
  it("requires two touch taps to toggle and leaves SVG links alone", async () => {
    const linked = '<svg viewBox="0 0 12000 8000"><a href="#detail"><text>Detail</text></a></svg>';
    await act(async () =>
      root.render(<GraphicViewer svg={linked} width={12000} height={8000} alt="Map" />),
    );
    region().setPointerCapture = vi.fn();
    const image = region().querySelector<HTMLElement>("[data-graphic-image]")!;
    const pointer = (target: Element, type: string) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 2,
          pointerType: "touch",
          button: 0,
          clientX: 100,
          clientY: 100,
          bubbles: true,
          cancelable: true,
        }),
      );
    await act(async () => {
      pointer(image, "pointerdown");
      pointer(region(), "pointerup");
    });
    expect(width()).toBeCloseTo(468);
    await act(async () => {
      pointer(image, "pointerdown");
      pointer(region(), "pointerup");
    });
    expect(width()).toBe(12000);
    const linkDown = new PointerEvent("pointerdown", {
      pointerId: 3,
      pointerType: "mouse",
      button: 0,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => region().querySelector("a")!.dispatchEvent(linkDown));
    expect(linkDown.defaultPrevented).toBe(false);
    expect(width()).toBe(12000);
  });
  it("steps on a fitted image's horizontal mouse drag and still pans when zoomed", async () => {
    const onStep = vi.fn();
    await act(async () =>
      root.render(
        <GraphicViewer svg={svg} width={12000} height={8000} alt="Map" onStep={onStep} />,
      ),
    );
    const viewport = region();
    viewport.setPointerCapture = vi.fn();
    const image = viewport.querySelector<HTMLElement>("[data-graphic-image]")!;
    function drag(target: Element, dx: number, dy: number, pointerType = "mouse") {
      function pointer(element: Element, type: string, x: number, y: number) {
        element.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 1,
            pointerType,
            button: 0,
            clientX: x,
            clientY: y,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      pointer(target, "pointerdown", 250, 180);
      pointer(viewport, "pointermove", 250 + dx, 180 + dy);
      pointer(viewport, "pointerup", 250 + dx, 180 + dy);
    }
    await act(async () => {
      drag(image, -30, 0);
      drag(image, -80, 70);
      drag(viewport, -80, 0);
      drag(image, -80, 0, "touch");
    });
    expect(onStep).not.toHaveBeenCalled();
    expect(width()).toBeCloseTo(468);
    viewport.scrollLeft = 0;
    await act(async () => {
      drag(image, -80, 0);
      drag(image, 80, 0);
    });
    expect(onStep.mock.calls).toEqual([[1], [-1]]);
    await act(async () => button("actual").click());
    expect(width()).toBe(12000);
    const before = viewport.scrollLeft;
    await act(async () => drag(image, -80, 0));
    expect(viewport.scrollLeft).toBeGreaterThan(before);
    expect(onStep).toHaveBeenCalledTimes(2);
  });
  it("does not turn the end of a pinch into a tap or a blank-space close", async () => {
    const close = vi.fn();
    await act(async () =>
      root.render(
        <GraphicViewer svg={svg} width={12000} height={8000} alt="Map" onBlankClick={close} />,
      ),
    );
    region().setPointerCapture = vi.fn();
    const image = region().querySelector<HTMLElement>("[data-graphic-image]")!;
    const pointer = (target: Element, type: string, id: number, x: number) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          pointerId: id,
          pointerType: "touch",
          button: 0,
          clientX: x,
          clientY: 100,
          bubbles: true,
          cancelable: true,
        }),
      );
    await act(async () => {
      pointer(image, "pointerdown", 1, 100);
      pointer(image, "pointerdown", 2, 160);
      pointer(region(), "pointermove", 2, 180);
      pointer(region(), "pointermove", 2, 220);
      pointer(region(), "pointerup", 1, 100);
      pointer(region(), "pointerup", 2, 220);
    });
    expect(width()).toBeCloseTo(936);
    expect(close).not.toHaveBeenCalled();
  });
});
