// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useVoiceRequestStatus } from "./useVoiceRequestStatus";

const api = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../../../services/api", () => ({ fetchVoiceAssistantStatus: api.fetch }));

describe("Prompt request observation", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onStatus = vi.fn();
  const onError = vi.fn();
  function Probe({ groupId = "A", requestId = "request-a", enabled = true }) {
    useVoiceRequestStatus({ groupId, requestId, enabled, onStatus, onError });
    return null;
  }
  const render = (props = {}) => act(async () => root.render(<Probe {...props} />));
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.clearAllMocks();
    api.fetch.mockResolvedValue({ ok: true, result: { secretary_tasks: [] } });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });
  it("surfaces a failed read and resumes read-only observation", async () => {
    api.fetch.mockRejectedValueOnce(new Error("Connection lost"));
    await render();
    expect(onError).toHaveBeenCalledWith("A", "request-a", "Connection lost");
    await advance(2000);
    expect(onStatus).toHaveBeenCalledWith("A", "request-a", { secretary_tasks: [] });
  });
});
