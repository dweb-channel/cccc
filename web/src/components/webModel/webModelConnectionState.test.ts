import { describe, expect, it } from "vite-plus/test";
import { webModelConnectionState } from "./webModelConnectionState";

describe("ChatGPT connection status authority", () => {
  it("keeps waiting and replacement states visible over an old binding", () => {
    const statuses = [
      ["waiting", "waiting"],
      ["awaiting_confirmation", "awaiting_confirmation"],
      ["failed", "replacement_failed"],
      ["interrupted", "replacement_interrupted"],
      ["cancelled", "replacement_cancelled"],
    ] as const;
    const observed = statuses.map(([state]) => {
      const { displayState, bound } = webModelConnectionState(
        { state, url: "https://chatgpt.com/c/old" },
        { ready: true },
      );
      return [state, displayState, bound];
    });
    expect(observed).toEqual(statuses.map(([state, display]) => [state, display, true]));
  });
  it("distinguishes a stopped bound Actor from browser authentication issues", () => {
    const pairing = { state: "bound", url: "https://chatgpt.com/c/old", actor_enabled: false };
    expect(webModelConnectionState(pairing, { active: false }).displayState).toBe("bound_stopped");
    expect(
      webModelConnectionState(pairing, { active: true, login_required: true }).displayState,
    ).toBe("login_required");
    expect(
      webModelConnectionState(pairing, { active: true, verification_required: true }).displayState,
    ).toBe("verification_required");
  });
  it("preserves the browser readiness reason when login is present", () => {
    const reasons = ["page_not_ready", "inspection_failed"];
    expect(
      reasons.map(
        (state) =>
          webModelConnectionState(
            { state: "bound" },
            { active: true, ready: false, login_required: false, state },
          ).displayState,
      ),
    ).toEqual(reasons);
  });
});
