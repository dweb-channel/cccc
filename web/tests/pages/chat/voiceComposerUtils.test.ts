import { describe, expect, it } from "vite-plus/test";

import {
  displayAskFeedbackStatus,
  mergeTranscriptChunks,
  normalizeVoiceRecognitionLanguageForBackend,
  shouldAutoOpenVoiceReplyBubble,
  voiceLanguageOptionValues,
  transcriptSeparator,
  voiceTranscriptItemsFromMeetingSession,
} from "../../../src/pages/chat/voice-secretary/voiceComposerUtils";

describe("transcript joining", () => {
  it("preserves separators across languages, punctuation and empty segments", () => {
    for (const [left, right, separator] of [
      ["好的。", "然后", ""],
      ["你好，", "world", ""],
      ["OK", "，然后", ""],
      ["先跑测试", "再提交", ""],
      ["了解です", "次へ", ""],
      ["使用", "CCCC", " "],
      ["CCCC", "发布", " "],
      ["OK.", "Next", " "],
      ["Hello", ", world", ""],
      ["Really", "?", ""],
      ["see (", "the notes", ""],
      ["안녕하세요", "반갑습니다", " "],
      ["", "text", ""],
      ["text ", "next", ""],
    ]) {
      expect(transcriptSeparator(left, right), JSON.stringify([left, right, separator])).toBe(
        separator,
      );
    }
  });

  it("does not add a space after full-width punctuation when merging chunks", () => {
    expect(mergeTranscriptChunks("好的。", "然后")).toBe("好的。然后");
    expect(mergeTranscriptChunks("好的", "然后")).toBe("好的然后");
    expect(mergeTranscriptChunks("OK.", "Next step")).toBe("OK. Next step");
    expect(mergeTranscriptChunks("同じ内容", "同じ内容")).toBe("同じ内容");
  });
});

describe("voice composer utils", () => {
  it("keeps pending and working requests active without inventing a reply", () => {
    for (const status of ["pending", "working"]) {
      expect(
        displayAskFeedbackStatus({
          request_id: "old-request",
          status,
          reply_text: "",
          created_at: "2000-01-01T00:00:00Z",
          updated_at: "2000-01-01T00:00:00Z",
        }),
        JSON.stringify([status]),
      ).toBe(status);
    }
  });

  it("maps mixed language to auto for browser ASR", () => {
    expect(normalizeVoiceRecognitionLanguageForBackend("mixed", "browser_asr")).toBe("auto");
    expect(voiceLanguageOptionValues("mixed", "browser_asr")).not.toContain("mixed");
    expect(voiceLanguageOptionValues("mixed", "assistant_service")).toContain("mixed");
  });

  it("opens only new observed or local replies and respects dismissal", () => {
    const reply = {
      requestId: "request-1",
      replyText: "reply",
      dismissKey: "request-1\u0001done\u0001reply",
    };
    for (const [label, change, expected] of [
      ["local", { isLocalRequest: true }, true],
      ["observed-active", { previousReplyKey: "active:working:2026-05-03T07:22:01Z" }, true],
      ["dismissed-local", { isLocalRequest: true, wasDismissed: true }, false],
      ["restored-final", {}, false],
    ] as const) {
      expect(shouldAutoOpenVoiceReplyBubble({ ...reply, ...change }), label).toBe(expected);
    }
  });

  it("does not restore ask or prompt sessions into document transcript", () => {
    expect(
      voiceTranscriptItemsFromMeetingSession(
        {
          session_id: "voice-ask",
          capture_mode: "instruction",
          document_path: "",
          diarization: {
            speaker_transcript_segments: [
              { speaker_label: "Speaker 1", text: "ask text", start_ms: 0, end_ms: 1000 },
            ],
          },
        },
        { documentPathFallback: "docs/voice.md" },
      ),
    ).toEqual([]);

    expect(
      voiceTranscriptItemsFromMeetingSession({
        session_id: "voice-prompt",
        capture_mode: "prompt",
        document_path: "docs/voice.md",
        diarization: {
          speaker_transcript_segments: [
            { speaker_label: "Speaker 1", text: "prompt text", start_ms: 0, end_ms: 1000 },
          ],
        },
      }),
    ).toEqual([]);
  });

  it("filters legacy semantic input sessions that predate capture_mode", () => {
    expect(
      voiceTranscriptItemsFromMeetingSession(
        {
          session_id: "input-legacy-prompt",
          document_path: "docs/voice.md",
          segments: [{ text: "Target: composer", trigger: { trigger_kind: "user_instruction" } }],
        },
        { documentPathFallback: "docs/voice.md" },
      ),
    ).toEqual([]);
  });

  it("does not restore speaker labels produced by the legacy midpoint mapper", () => {
    const items = voiceTranscriptItemsFromMeetingSession({
      session_id: "meeting-midpoint",
      capture_mode: "document",
      document_path: "docs/voice.md",
      segments: [{ segment_id: "raw", text: "多人会议原始整段", start_ms: 0, end_ms: 10_000 }],
      diarization: {
        model_id: "sherpa_onnx_diarization_pyannote_3dspeaker_zh",
        speaker_transcript_model_id: "sherpa_onnx_diarization_pyannote_3dspeaker_zh",
        speaker_transcript_segments: [
          {
            text: "多人会议原始整段",
            start_ms: 0,
            end_ms: 10_000,
            speaker_label: "Speaker 12",
            speaker_index: 11,
          },
        ],
      },
    });

    expect(items).toHaveLength(1);
    expect(items[0]?.speakerLabel).toBeUndefined();
    expect(items[0]?.speakerIndex).toBeUndefined();
  });
});
