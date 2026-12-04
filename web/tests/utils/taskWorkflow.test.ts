import { describe, expect, it } from "vite-plus/test";
import {
  evaluateTaskWorkflow,
  getTaskDisplaySummary,
  getTaskTypeDefinition,
  recommendTaskType,
  resolveTaskType,
} from "../../src/utils/taskWorkflow";

describe("taskWorkflow", () => {
  it("defaults root work to standard and subtasks to free", () => {
    expect(recommendTaskType({ parentId: "" })).toBe("standard");
    expect(recommendTaskType({ parentId: "T001" })).toBe("free");
    expect(resolveTaskType({ parent_id: "" })).toBe("standard");
    expect(resolveTaskType({ parent_id: "T001" })).toBe("free");
  });

  it("collapses legacy task-type aliases into the new taxonomy", () => {
    expect(resolveTaskType({ task_type: "root" })).toBe("standard");
    expect(resolveTaskType({ task_type: "reviewer" })).toBe("standard");
    expect(resolveTaskType({ task_type: "release" })).toBe("standard");
    expect(resolveTaskType({ parent_id: "T001", task_type: "lean" })).toBe("free");
  });

  it("treats optimization tasks as metric-sensitive work", () => {
    const coverage = evaluateTaskWorkflow({
      task_type: "optimization",
      assignee: "peer1",
      status: "done",
      outcome: "Attempt cut cold-start latency from 410 ms to 290 ms.",
      notes: [
        "Goal:",
        "- Reduce cold-start latency for the group context page",
        "",
        "Success Criteria:",
        "- Median latency drops without breaking cache freshness",
        "",
        "Required Evidence:",
        "- Bench output and smoke checks",
        "",
        "Baseline:",
        "- 410 ms median",
        "",
        "Primary Metric:",
        "- Median cold-start latency",
        "",
        "Verifier Boundary:",
        "- Same browser profile and same mock dataset",
        "",
        "Closeout Verdict:",
        "- DONE_WITH_CONCERNS",
        "",
        "Verification Summary:",
        "- Benchmark and manual smoke both passed",
      ].join("\n"),
    });

    expect(coverage.isOptimization).toBe(true);
    expect(coverage.needsContract).toBe(false);
    expect(coverage.needsCloseout).toBe(true);
    expect(coverage.missingCloseout).toEqual(["Attempt decision"]);
  });

  it("extracts optimization exploration residue without adding new task state", () => {
    const coverage = evaluateTaskWorkflow({
      task_type: "optimization",
      assignee: "peer1",
      status: "active",
      notes: [
        "Goal:",
        "- Reduce cold-start latency for the context page",
        "",
        "Success Criteria:",
        "- Median latency drops without stale cache regressions",
        "",
        "Required Evidence:",
        "- Bench output and smoke verification",
        "",
        "Baseline:",
        "- 410 ms median",
        "",
        "Primary Metric:",
        "- Median cold-start latency",
        "",
        "Verifier Boundary:",
        "- Same browser profile and same dataset",
        "",
        "Current Best:",
        "- Tightened parser cache invalidation and kept cache freshness stable",
        "",
        "Frontier Next:",
        "- Try narrower hydration deferral on the heaviest panel only",
        "",
        "Attempt Log:",
        "- [discard] widened preload scope | metric: 410 ms -> 405 ms | evidence: bench-a",
        "- [keep] tightened parser cache invalidation | metric: 410 ms -> 290 ms | evidence: bench-b",
      ].join("\n"),
    });

    expect(coverage.hasCurrentBest).toBe(true);
    expect(coverage.currentBestSummary).toContain("Tightened parser cache invalidation");
    expect(coverage.hasFrontierNext).toBe(true);
    expect(coverage.frontierNextSummary).toContain("narrower hydration deferral");
    expect(coverage.hasAttemptLog).toBe(true);
    expect(coverage.latestAttemptVerdict).toBe("keep");
    expect(coverage.latestAttemptSummary).toContain("tightened parser cache invalidation");
  });

  it("does not treat raw starter placeholders as completed workflow fields", () => {
    const optimization = getTaskTypeDefinition("optimization");
    const coverage = evaluateTaskWorkflow({
      task_type: "optimization",
      assignee: "",
      status: "active",
      notes: optimization.starterNotes,
      checklist: optimization.starterChecklist,
      outcome: "",
    });

    expect(coverage.needsContract).toBe(true);
    expect(coverage.hasGoal).toBe(false);
    expect(coverage.hasSuccessCriteria).toBe(false);
    expect(coverage.hasRequiredEvidence).toBe(false);
    expect(coverage.hasBaseline).toBe(false);
    expect(coverage.hasPrimaryMetric).toBe(false);
    expect(coverage.hasVerifierBoundary).toBe(false);
    expect(coverage.hasCurrentBest).toBe(false);
    expect(coverage.hasFrontierNext).toBe(false);
    expect(coverage.hasAttemptLog).toBe(false);
  });

  it("uses outcome, then current best, then goal as the display summary fallback chain", () => {
    expect(
      getTaskDisplaySummary({
        task_type: "standard",
        notes: "Goal:\n- Ship the 0.4.7 release cleanly",
        outcome: "",
      }),
    ).toContain("Ship the 0.4.7 release cleanly");

    expect(
      getTaskDisplaySummary({
        task_type: "standard",
        notes: "Goal:\n- Ship the 0.4.7 release cleanly",
        outcome: "Release shipped with smoke verification.",
      }),
    ).toBe("Release shipped with smoke verification.");

    expect(
      getTaskDisplaySummary({
        task_type: "optimization",
        notes: [
          "Goal:",
          "- Reduce cold-start latency",
          "",
          "Current Best:",
          "- Tightened parser cache invalidation and held cache freshness stable",
        ].join("\n"),
        outcome: "",
      }),
    ).toContain("Tightened parser cache invalidation");
  });
});
