// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  useLiveWorkPhase,
  useLiveWorkPhaseStore,
  usePublishLiveWorkPhases,
} from "./useLiveWorkPhaseStore";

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

  it("hands a reader the phase the dock is drawing, and updates with it", async () => {
    await render({
      groupId: "g1",
      items: [{ actorId: "claude", liveWorkCard: { phase: "pending" } }],
    });
    expect(read()).toBe("pending");

    await render({
      groupId: "g1",
      items: [{ actorId: "claude", liveWorkCard: { phase: "failed" } }],
    });
    expect(read()).toBe("failed");

    await render({ groupId: "g1", items: [{ actorId: "claude", liveWorkCard: null }] });
    expect(read()).toBe("none");
  });

  it("gives nothing to a reader of another Group", async () => {
    await render(
      { groupId: "g1", items: [{ actorId: "claude", liveWorkCard: { phase: "streaming" } }] },
      "g2",
    );
    expect(read()).toBe("none");
  });

  it("forgets the phases once the dock is gone, so a stale reply cannot linger", async () => {
    await render({
      groupId: "g1",
      items: [{ actorId: "claude", liveWorkCard: { phase: "failed" } }],
    });
    expect(read()).toBe("failed");

    await render(null);
    expect(read()).toBe("none");
  });

  it("keeps the same snapshot when the dock republishes unchanged phases", async () => {
    const items = () => [{ actorId: "claude", liveWorkCard: { phase: "streaming" } }];
    await render({ groupId: "g1", items: items() });
    const first = useLiveWorkPhaseStore.getState().phaseByActorId;

    await render({ groupId: "g1", items: items() });

    expect(useLiveWorkPhaseStore.getState().phaseByActorId).toBe(first);
  });
});
