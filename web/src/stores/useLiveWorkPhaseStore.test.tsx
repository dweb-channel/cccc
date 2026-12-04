// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { useLiveWorkPhase, usePublishLiveWorkPhases } from "./useLiveWorkPhaseStore";

type Item = { actorId: string; liveWorkCard: { phase: string } | null };

function Dock({ groupId, items }: { groupId: string; items: Item[] }) {
  usePublishLiveWorkPhases(groupId, items);
  return null;
}
function Reader({ groupId, actorId }: { groupId: string; actorId: string }) {
  return <output>{useLiveWorkPhase(groupId, actorId) || "none"}</output>;
}

describe("live work phases shared by the member dock", () => {
  const host = document.createElement("div");
  let root: Root;
  const read = () => host.querySelector("output")!.textContent;
  const render = (dock: { groupId: string; items: Item[] } | null, readGroup = "g1") =>
    act(async () =>
      root.render(
        <>
          {dock ? <Dock {...dock} /> : null}
          <Reader groupId={readGroup} actorId="claude" />
        </>,
      ),
    );

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("gives nothing to a reader of another Group", async () => {
    await render(
      { groupId: "g1", items: [{ actorId: "claude", liveWorkCard: { phase: "streaming" } }] },
      "g2",
    );
    expect(read()).toBe("none");
  });
});
