import { describe, expect, it } from "vite-plus/test";
import type { SecretaryTaskSummary } from "../../../types";
import { normalizeAssistantStateResult } from "../../../services/api/groups";
import { currentVoiceAskTask, voiceAskStatusTone } from "./voiceAskStatus";

const previous: SecretaryTaskSummary = {
  task_id: "previous-task",
  target: {
    group_id: "A",
    scope_key: "scope",
    kind: "ask",
    document_path: "",
    request_id: "request",
  },
  phase: "needs_user",
  cleanup_confirmed: true,
  created_at: "",
  updated_at: "",
  source_count: 1,
  preview: "Question",
  diagnostic: "",
  projection_error: "",
  previous_task_id: "",
  superseded_by: "",
  candidate_available: false,
  projected_at: "confirmed",
};
const successor: SecretaryTaskSummary = {
  ...previous,
  task_id: "successor-task",
  phase: "queued",
  previous_task_id: "previous-task",
  projected_at: "",
};

describe("Ask task and reply authority", () => {
  it("does not replace an accepted successor with its earlier task's delayed snapshot", () => {
    expect(currentVoiceAskTask([previous], "A", "request", successor)).toEqual(successor);
    expect(
      currentVoiceAskTask(
        [{ ...previous, target: { ...previous.target, group_id: "B" } }],
        "A",
        "request",
        successor,
      ),
    ).toEqual(successor);
  });

  it("preserves canonical task identity while normalizing status responses", () => {
    const result = normalizeAssistantStateResult("A", {
      ask_requests: [
        {
          request_id: "request",
          status: "done",
          reply_text: "Answer",
          secretary_task_id: "successor-task",
        },
      ],
    });
    expect(result.ask_requests?.[0]).toMatchObject({ secretary_task_id: "successor-task" });
  });
});

describe("Ask status tone", () => {
  it("gives each status the corresponding tone", () => {
    expect(voiceAskStatusTone("needs_user")).toBe("warning");
    expect(voiceAskStatusTone("unconfirmed")).toBe("warning");
    expect(voiceAskStatusTone(" FAILED ")).toBe("error");
    expect(voiceAskStatusTone("handed_off")).toBe("info");
    for (const status of ["pending", "working", "done", "cancelled", "", "unknown"])
      expect(voiceAskStatusTone(status)).toBeUndefined();
  });
});
