import { describe, expect, it } from "vite-plus/test";
import type { AgentState } from "../../../src/types";
import {
  alignTaskDraftTaskType,
  agentWarm,
  hasRecoveryCues,
  isVisibleContextAgent,
  recoverySummary,
  waitingLabel,
} from "../../../src/components/ContextModal/model";

describe("ContextModal waiting_on labels", () => {
  const tr = (key: string, fallback: string) => `tx:${key}:${fallback}`;

  it("formats waiting_on labels through the translator", () => {
    expect(waitingLabel("user", tr)).toBe("tx:context.waitingOnUser:Waiting on user");
    expect(waitingLabel("", tr)).toBe("tx:context.none:None");
  });
});

describe("ContextModal task draft task type", () => {
  it("only re-aligns the untouched structure-default type when parent shape changes", () => {
    expect(alignTaskDraftTaskType("standard", "T001", "")).toBe("free");
    expect(alignTaskDraftTaskType("free", "", "T001")).toBe("standard");
    expect(alignTaskDraftTaskType("optimization", "T001", "")).toBe("optimization");
    expect(alignTaskDraftTaskType("free", "T001", "")).toBe("free");
    expect(alignTaskDraftTaskType("optimization", "")).toBe("optimization");
  });
});

describe("ContextModal visible agents", () => {
  it("hides empty agent ids from the default agents view", () => {
    expect(isVisibleContextAgent({ id: "" })).toBe(false);
    expect(isVisibleContextAgent({ id: "foreman-1" })).toBe(true);
  });
});

describe("ContextModal recovery cues", () => {
  const tr = (_key: string, fallback: string, options?: Record<string, unknown>) =>
    fallback.replace("{{count}}", String(options?.count ?? ""));

  it("ignores legacy resume_hint and summarizes open loops and commitments", () => {
    const legacyAgent = {
      id: "peer-1",
      warm: { resume_hint: "legacy cue" },
    } as unknown as AgentState;

    expect(agentWarm(legacyAgent)).not.toHaveProperty("resumeHint");
    expect(hasRecoveryCues(legacyAgent)).toBe(false);
    expect(recoverySummary(legacyAgent, tr)).toBe("No recovery cues");

    const currentAgent = {
      id: "peer-1",
      warm: { open_loops: ["verify migration"], commitments: ["report residual risk"] },
    } as AgentState;

    expect(hasRecoveryCues(currentAgent)).toBe(true);
    expect(recoverySummary(currentAgent, tr)).toBe("1 open loops · 1 commitments");
  });
});
