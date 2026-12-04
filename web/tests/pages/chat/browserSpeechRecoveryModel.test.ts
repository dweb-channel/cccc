import { describe, expect, it } from "vite-plus/test";

import { shouldScheduleBrowserSpeechErrorRestart } from "../../../src/pages/chat/voice-secretary/browserSpeechRecoveryModel";

describe("browser speech recovery", () => {
  it("keeps network recovery passive and restarts other recoverable errors", () => {
    for (const [error, restart] of [
      ["network", false],
      ["no-speech", true],
      ["aborted", true],
      ["audio-capture", true],
      ["", true],
    ] as const) {
      expect(shouldScheduleBrowserSpeechErrorRestart(error), JSON.stringify(error)).toBe(restart);
    }
  });
});

import {
  BrowserSpeechRecoveryBudget,
  isQuietBrowserSpeechError,
} from "../../../src/pages/chat/voice-secretary/browserSpeechRecoveryModel";

describe("browser speech restart budget", () => {
  it("bounds repeated recoverable failures and counts duplicate callbacks once", () => {
    for (const error of ["network", "audio-capture", "start-failed"]) {
      const budget = new BrowserSpeechRecoveryBudget();
      for (let attempt = 1; attempt <= 8; attempt++) {
        budget.beginCycle();
        budget.recordError(error);
        budget.recordError(error); // Duplicate callbacks are still one failed attempt.
        expect(budget.endCycle(100), JSON.stringify([error])).toBe(attempt === 8);
        expect(budget.failures, JSON.stringify([error])).toBe(attempt);
      }
      expect(isQuietBrowserSpeechError(error), JSON.stringify([error])).toBe(false);
    }
  });

  it("preserves long quiet sessions and successful continuous dictation", () => {
    const budget = new BrowserSpeechRecoveryBudget();
    for (let cycle = 0; cycle < 20; cycle++) {
      budget.beginCycle();
      budget.recordError("no-speech");
      expect(budget.endCycle(30_000)).toBe(false);
      budget.beginCycle();
      budget.recordResult();
      expect(budget.endCycle(100)).toBe(false);
    }
    expect(budget.failures).toBe(0);
  });
});
