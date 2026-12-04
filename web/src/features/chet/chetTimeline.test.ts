import { describe, expect, it } from "vite-plus/test";
import type { ChetRecord, ChetStatus } from "../../services/api/chet";
import {
  buildChetTimeline,
  missingRequestIds,
  type ChetLiveView,
  type ChetRequestItem,
} from "./chetTimeline";

const at = (minute: number) => `2026-11-01T10:${String(minute).padStart(2, "0")}:00.000000Z`;

function input(id: string, text = `ask ${id}`, minute = 0): ChetRecord {
  return { kind: "input", id, created_at: at(minute), request: { text, context: null } };
}

function result(
  id: string,
  inputIds: string[],
  status = "completed",
  turn = `turn-${id}`,
): ChetRecord {
  return {
    kind: "result",
    id,
    created_at: at(30),
    input_ids: inputIds,
    outcome: { generation: "g1", turn_id: turn, status, text: `answer ${turn}`, error: "" },
  };
}

function status(overrides: Partial<ChetStatus> = {}): ChetStatus {
  return {
    generation: "g1",
    preparing: [],
    queued: [],
    working: [],
    history_write_failed: false,
    start_problem: null,
    owner_busy: false,
    ...overrides,
  };
}

function view(overrides: Partial<ChetLiveView> = {}): ChetLiveView {
  return { status: status(), assumedLive: new Set(), settledLive: new Set(), ...overrides };
}

function delegation(id: string, minute = 3): ChetRecord {
  return {
    kind: "voice_delegation",
    id,
    created_at: at(minute),
    delegation: { call_id: "c", delegation_id: `d-${id}`, text: `task ${id}` },
  };
}

function receipt(id: string, inputId: string): ChetRecord {
  return {
    kind: "receipt",
    id,
    created_at: at(4),
    input_id: inputId,
    receipt: { generation: "g1", turn_id: "t" },
  };
}

function groupInput(id: string, minute = 1): ChetRecord {
  return {
    kind: "group_input",
    id,
    created_at: at(minute),
    input: {
      group_id: "g-a",
      group_generation: "gen-a",
      event_id: `e-${id}`,
      sender: { kind: "actor", actor_id: "peer-1" },
      reply_to: null,
    },
  };
}

function dispatch(id: string, inputId: string): ChetRecord {
  return { kind: "group_dispatch", id, created_at: at(2), input_id: inputId };
}

function spoken(id: string, seq: number, role: "user" | "assistant"): ChetRecord {
  return {
    kind: "transcript",
    id,
    created_at: at(5),
    transcript: {
      call_id: "c",
      turn_id: id,
      seq,
      role,
      text: id,
      final_update: true,
      complete: true,
    },
  };
}

/** Each item as `request:<id>` or `<role>:<turn>`, in timeline order. */
const order = (records: ChetRecord[], live = view(), fetched = new Map()) =>
  buildChetTimeline(records, live, [], fetched).map((item) =>
    item.kind === "request" ? `request:${item.id}` : `${item.role}:${item.text}`,
  );

const requests = (records: ChetRecord[], live = view()) =>
  buildChetTimeline(records, live).filter(
    (item): item is ChetRequestItem => item.kind === "request",
  );

describe("buildChetTimeline", () => {
  it("tells an expired Group wait from other cancellations", () => {
    const [expired, withdrawn] = requests([
      input("a"),
      input("b"),
      {
        kind: "not_started",
        id: "n1",
        created_at: at(1),
        input_id: "a",
        reason: "cancelled",
        wait_expired: true,
      },
      { kind: "not_started", id: "n2", created_at: at(1), input_id: "b", reason: "cancelled" },
    ]);
    expect(expired).toMatchObject({ state: "not_started", notStartedReason: "wait_expired" });
    expect(withdrawn).toMatchObject({ state: "not_started", notStartedReason: "cancelled" });
  });

  it("derives live phases only from status that can confirm them", () => {
    const records = [input("p"), input("q"), input("w")];
    const live = requests(
      records,
      view({ status: status({ preparing: ["p"], queued: ["q"], working: ["w"] }) }),
    );
    expect(live.map((item) => item.state)).toEqual(["preparing", "queued", "working"]);
  });

  it("shows running work whose request is on an earlier page", () => {
    const receipt: ChetRecord = {
      kind: "receipt",
      id: "rc",
      created_at: at(4),
      input_id: "old",
      receipt: { generation: "g1", turn_id: "t" },
    };
    const live = view({ status: status({ working: ["old", "older"] }) });
    expect(missingRequestIds([input("a"), receipt], live.status)).toEqual(["old", "older"]);
    // At its receipt, or after everything when only status names it.
    const items = requests([input("a"), receipt], live);
    expect(items.map((item) => [item.id, item.state, item.sourceMissing])).toEqual([
      ["a", "unconfirmed", false],
      ["old", "working", true],
      ["older", "working", true],
    ]);
  });

  it("keeps settled live voice work last, through a busy owner, and states only what is known", () => {
    const records = [delegation("v"), receipt("rc", "v"), spoken("question", 1, "user")];
    const settledLive = new Set(["v"]);
    expect(order(records, view({ status: status({ working: ["v"] }), settledLive }))).toEqual([
      "user:question",
      "request:v",
    ]);
    const busy = view({ status: status({ owner_busy: true }), settledLive });
    expect(order(records, busy)).toEqual(["user:question", "request:v"]);
    expect(requests(records, busy)[0].state).toBe("checking");
    // A free owner that no longer reports it settles it back at its receipt.
    expect(order(records)).toEqual(["request:v", "user:question"]);
    expect(requests(records)[0].state).toBe("received_unconfirmed");
  });

  it("leaves text requests where they were and shows a mixed turn's answer once", () => {
    const records = [
      input("a"),
      delegation("v"),
      spoken("question", 1, "user"),
      result("ra", ["a"], "completed", "shared"),
      result("rv", ["v"], "completed", "shared"),
    ];
    expect(order(records)).toEqual(["request:a", "user:question", "request:v"]);
    const [text, voice] = requests(records);
    expect(text).toMatchObject({ source: "text", outcomeShownLater: true });
    expect(voice).toMatchObject({ source: "voice", outcomeShownLater: false });
  });

  it("shows each turn once, in the order the call first saw it", () => {
    const transcript = (id: string, turn: string, seq: number, role: "user" | "assistant") =>
      ({
        kind: "transcript",
        id,
        created_at: at(5),
        transcript: {
          call_id: "c",
          turn_id: turn,
          seq,
          role,
          text: turn,
          final_update: true,
          complete: true,
        },
      }) as ChetRecord;
    // The question's transcription finished after the reply it prompted.
    const items = buildChetTimeline(
      [
        transcript("1", "reply", 2, "assistant"),
        transcript("2", "question", 1, "user"),
        transcript("3", "question", 1, "user"),
      ],
      view(),
    );
    expect(items.map((item) => (item.kind === "transcript" ? item.text : ""))).toEqual([
      "question",
      "reply",
    ]);
  });

  it("reads an earlier page's Group message that a dispatch names", () => {
    const records = [dispatch("x", "old")];
    expect(missingRequestIds(records)).toEqual(["old"]);
    const fetched = new Map([
      ["old", groupInput("old") as Extract<ChetRecord, { kind: "group_input" }>],
    ]);
    const [item] = buildChetTimeline(records, view(), [], fetched) as ChetRequestItem[];
    expect(item).toMatchObject({ id: "old", source: "group", state: "unconfirmed" });
    expect(item.group?.message).toBeNull();
  });

  it("adds this browser's sends until history shows them", () => {
    const local = [
      { id: "s", text: "sending", context: null, createdAt: at(9), phase: "sending" as const },
      { id: "u", text: "unknown", context: null, createdAt: at(9), phase: "unknown" as const },
      { id: "c", text: "conflict", context: null, createdAt: at(9), phase: "conflict" as const },
      {
        id: "r",
        text: "registered",
        context: null,
        createdAt: at(9),
        phase: "registered" as const,
      },
      { id: "a", text: "shown", context: null, createdAt: at(9), phase: "registered" as const },
    ];
    const items = buildChetTimeline([input("a")], view(), local) as ChetRequestItem[];
    expect(items.map((item) => [item.id, item.state])).toEqual([
      ["a", "unconfirmed"],
      ["s", "sending"],
      ["u", "send_unknown"],
      ["c", "send_conflict"],
      ["r", "preparing"],
    ]);
  });
});
