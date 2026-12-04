import { beforeEach, describe, expect, it } from "vite-plus/test";

import { useComposerStore } from "../../../stores/useComposerStore";

import { hashComposerSnapshot } from "./voiceComposerUtils";
import {
  mergeVoiceComposerDraftText,
  routeVoiceTextToComposerGroup,
} from "./voiceComposerDraftRouting";

beforeEach(() => {
  useComposerStore.setState({
    ...useComposerStore.getInitialState(),
    activeGroupId: "new-group",
    composerText: "new group draft",
    drafts: {},
  });
});

describe("voice composer draft routing", () => {
  it("checks the original Group draft after navigation instead of the visible composer", () => {
    const store = useComposerStore.getState();
    const expectedSnapshotHash = hashComposerSnapshot(store.composerText);
    store.setComposerText("edited original Group");
    store.switchGroup("new-group", "other-group");
    store.setComposerText("other Group typing");
    expect(
      routeVoiceTextToComposerGroup({
        groupId: "new-group",
        text: "late refinement",
        mode: "replace",
        expectedSnapshotHash,
      }),
    ).toBe("changed");
    expect(useComposerStore.getState().drafts["new-group"].composerText).toBe(
      "edited original Group",
    );
    expect(useComposerStore.getState().composerText).toBe("other Group typing");
  });

  it.each([
    { mode: "append" as const, text: "voice", expected: "original voice" },
    { mode: "replace" as const, text: "original", expected: "original" },
  ])(
    "preserves the background draft's destination but retires its retry identity on $mode",
    ({ mode, text, expected }) => {
      const attachment = new File(["attachment"], "example.txt");
      const replyTarget = {
        eventId: "event-1",
        by: "peer-1",
        text: "question",
        remoteDstGroupId: "destination",
        remoteDstTo: ["peer-2"],
      };
      useComposerStore.setState({ activeGroupId: "old-group", composerText: "" });
      const store = useComposerStore.getState();
      store.enqueueFailedSend({
        id: "send-1",
        originGroupId: "old-group",
        destGroupId: "destination",
        retryKey: "original-request",
        composerText: "original",
        composerFiles: [attachment],
        toText: "peer-2",
        replyTarget,
        quotedPresentationRef: null,
        quotedVoiceDocumentRef: null,
        messageMode: "send",
      });
      expect(store.restoreFailedSend("old-group", "send-1")).toBe(true);
      store.switchGroup("old-group", "new-group");
      expect(useComposerStore.getState().drafts["old-group"].retryCandidate?.id).toBe("send-1");

      expect(routeVoiceTextToComposerGroup({ groupId: "old-group", text, mode })).toBe("draft");
      const draft = useComposerStore.getState().drafts["old-group"];
      expect(draft.composerText).toBe(expected);
      expect(draft.destGroupId).toBe("destination");
      expect(draft.replyTarget).toEqual(replyTarget);
      expect(draft.toText).toBe("peer-2");
      expect(draft.composerFiles).toEqual([attachment]);
      expect(draft.composerFiles[0]).toBe(attachment);
      expect(draft.retryCandidate).toBeNull();
      expect(useComposerStore.getState().composerText).toBe("");

      store.switchGroup("new-group", "old-group");
      const restored = useComposerStore.getState();
      expect(restored.destGroupId).toBe("destination");
      expect(restored.retryCandidate).toBeNull();
    },
  );

  it("appends text with the source language, punctuation and list separators", () => {
    const samples = [
      ["好的。", "然后发布", "好的。然后发布"],
      ["Run the tests", "then commit", "Run the tests then commit"],
      ["Hello", ", world", "Hello, world"],
      ["", "voice", "voice"],
      ["Please check:", "1. totals\n2. coupons", "Please check:\n1. totals\n2. coupons"],
    ] as const;
    expect(
      samples.map(([current, transcript]) => [
        current,
        transcript,
        mergeVoiceComposerDraftText(current, transcript, "append"),
      ]),
    ).toEqual(samples);
  });
});
