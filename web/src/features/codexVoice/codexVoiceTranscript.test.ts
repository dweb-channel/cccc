import { describe, expect, it } from "vitest";
import { RealtimeTranscriptAccumulator, realtimeTranscriptUpdate } from "./codexVoiceProtocol";

function receive(transcripts: RealtimeTranscriptAccumulator, event: unknown): void {
  transcripts.observeTurn(event);
  const update = realtimeTranscriptUpdate(event);
  if (update) transcripts.apply(update);
}

describe("Codex Voice transcript identity", () => {
  it("does not bind a new draft to an old turn's repeated final or late created event", () => {
    const transcripts = new RealtimeTranscriptAccumulator();
    receive(transcripts, {
      type: "turn.done",
      turn: { id: "u1", role: "user", transcript: "First." },
    });
    receive(transcripts, { type: "input_transcript.added", item: { text: "Next" } });
    receive(transcripts, {
      type: "turn.done",
      turn: { id: "u1", role: "user", transcript: "First." },
    });
    receive(transcripts, { type: "turn.created", turn: { id: "u1", role: "user" } });
    receive(transcripts, { type: "input_transcript.added", item: { text: " question." } });
    receive(transcripts, { type: "turn.created", turn: { id: "u2", role: "user" } });
    expect(transcripts.history()).toEqual([
      { id: "u1", role: "user", text: "First.", final: true },
      { id: "u2", role: "user", text: "Next question.", final: false },
    ]);
  });
});

describe("Chet history record of a call", () => {
  it("records a Grok call's turns from its own event names", () => {
    const transcripts = new RealtimeTranscriptAccumulator();
    transcripts.bindCall("call-g", true);
    const grok = (event: unknown) => {
      const update = realtimeTranscriptUpdate(event, "grok");
      if (update) transcripts.apply(update);
    };
    grok({
      type: "conversation.item.input_audio_transcription.updated",
      item_id: "i1",
      transcript: "明天",
    });
    grok({ type: "response.output_audio_transcript.delta", response_id: "r1", delta: "十点" });
    expect(transcripts.takeFinished()).toEqual([]);
    grok({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "i1",
      transcript: "明天几点开会？",
    });
    grok({
      type: "response.output_audio_transcript.done",
      response_id: "r1",
      transcript: "十点。",
    });
    expect(transcripts.takeFinished()).toMatchObject([
      { turn_id: "i1", seq: 1, role: "user", text: "明天几点开会？", final_update: true },
      { turn_id: "r1", seq: 2, role: "assistant", text: "十点。", final_update: true },
    ]);
  });

  it("keeps the streamed words of a turn that finished without a final transcript", () => {
    const transcripts = new RealtimeTranscriptAccumulator();
    transcripts.bindCall("call-1", true);
    receive(transcripts, { type: "output_transcript.added", item: { text: "Hi" } });
    receive(transcripts, { type: "turn.created", turn: { id: "a1", role: "assistant" } });
    receive(transcripts, { type: "output_transcript.added", item: { text: " there" } });
    transcripts.completeTurn("a1", "assistant");
    expect(transcripts.takeFinished()).toMatchObject([
      { turn_id: "a1", text: "Hi there", final_update: true, complete: true },
    ]);
  });

  it("clips a turn beyond the history limit without splitting a character, and says so", () => {
    const transcripts = new RealtimeTranscriptAccumulator();
    transcripts.bindCall("call-1", true);
    receive(transcripts, {
      type: "turn.done",
      turn: { id: "u1", role: "user", transcript: "🙂".repeat(9000) },
    });
    const [frame] = transcripts.takeFinished();
    expect(frame.text).toBe("🙂".repeat(8192));
    expect(frame).toMatchObject({ final_update: true, complete: false });
  });

  it("shows history's answer for each turn, and an unanswered one as unconfirmed", () => {
    const transcripts = new RealtimeTranscriptAccumulator();
    transcripts.bindCall("call-1", true);
    for (const id of ["u1", "u2", "u3"]) {
      receive(transcripts, { type: "turn.done", turn: { id, role: "user", transcript: id } });
    }
    const [saved, unknown] = transcripts.takeFinished();
    expect(transcripts.receipt(saved.id, "saved")).toBe(true);
    expect(transcripts.receipt(saved.id, "not_saved")).toBe(false);
    expect(transcripts.receipt(unknown.id, "some future answer")).toBe(true);
    // The socket closed before the third was answered.
    expect(transcripts.abandonOffered()).toBe(true);
    expect(transcripts.history().map((turn) => turn.save)).toEqual([
      "saved",
      "unconfirmed",
      "unconfirmed",
    ]);
  });
});
