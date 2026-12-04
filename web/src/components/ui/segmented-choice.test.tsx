// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { SegmentedChoice } from "./segmented-choice";

describe("SegmentedChoice", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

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

  it("does not report clicking the already checked radio as a new choice", async () => {
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        <SegmentedChoice
          fill={false}
          ariaLabel="Scope"
          value="off"
          onChange={onChange}
          options={[
            { value: "off", label: "Off" },
            { value: "all", label: "All" },
          ]}
        />,
      ),
    );
    const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    await act(async () => radios[0].click());
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => radios[1].click());
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("all");
  });
});
