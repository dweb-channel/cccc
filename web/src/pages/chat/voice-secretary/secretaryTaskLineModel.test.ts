import { describe, expect, it } from "vite-plus/test";
import type { SecretaryTaskSummary } from "../../../types";
import { secretaryTaskNeedsAttention, summarizeSecretaryTasks } from "./secretaryTaskLineModel";

const base: SecretaryTaskSummary = {
  task_id: "t",
  target: {
    group_id: "A",
    scope_key: "s",
    kind: "document",
    document_path: "d.md",
    request_id: "r",
  },
  phase: "done",
  cleanup_confirmed: true,
  created_at: "",
  updated_at: "",
  source_count: 1,
  preview: "",
  diagnostic: "",
  projection_error: "",
  previous_task_id: "",
  superseded_by: "",
  candidate_available: false,
};
const task = (patch: Partial<SecretaryTaskSummary>) => ({ ...base, ...patch });

describe("secretary task line summary", () => {
  it("does not treat superseded or cancelled tasks as needing attention", () => {
    expect(secretaryTaskNeedsAttention(task({ phase: "failed", superseded_by: "next" }))).toBe(
      false,
    );
    expect(secretaryTaskNeedsAttention(task({ phase: "cancelled" }))).toBe(false);
    expect(summarizeSecretaryTasks([task({ phase: "cancelled" })], { unprocessed: 0 })).toEqual({
      kind: "recent",
      count: 1,
    });
  });
});
