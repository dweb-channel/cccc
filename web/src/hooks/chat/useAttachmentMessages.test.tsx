// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { searchChatMessages } from "../../services/api";
import { clearAuthToken } from "../../services/api/base";
import type { LedgerEvent } from "../../types";
import { resetKeptAttachmentPages, useAttachmentMessages } from "./useAttachmentMessages";

vi.mock("../../services/api", () => ({ searchChatMessages: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let host: HTMLDivElement;
let list: ReturnType<typeof useAttachmentMessages>;
/** The rows each render showed. */
const shown: (string | undefined)[][] = [];
const file = { kind: "file", path: "state/blobs/0123_report.pdf", title: "report.pdf" };
const withFile = (id: string, by = "leader"): LedgerEvent => ({
  id,
  by,
  kind: "chat.message",
  group_id: "g",
  ts: "2026-12-01T00:00:00Z",
  data: { text: id, attachments: [file] },
});
const plain = (id: string, by = "leader"): LedgerEvent => ({
  ...withFile(id, by),
  data: { text: id, attachments: [] },
});
const page = (events: LedgerEvent[], has_more = false) => ({
  ok: true as const,
  result: { events, has_more, count: events.length },
});
const ids = () => list.events.map((event) => event.id);

function Harness(props: { group?: string; senders?: string[]; live?: LedgerEvent[] }) {
  list = useAttachmentMessages(props.group ?? "g", props.senders ?? [], props.live ?? []);
  shown.push(list.events.map((event) => event.id));
  return null;
}
async function render(props: Parameters<typeof Harness>[0] = {}) {
  await act(async () => root.render(<Harness {...props} />));
}
async function unmount() {
  await act(async () => root.unmount());
  root = createRoot(host);
}

beforeEach(() => {
  vi.resetAllMocks();
  resetKeptAttachmentPages();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("adds messages with attachments that arrive after the newest page, from the right senders", async () => {
  vi.mocked(searchChatMessages).mockResolvedValueOnce(page([withFile("m1"), withFile("m3")]));
  const older = withFile("m2");
  await render({ senders: ["leader"], live: [older, withFile("m3")] });
  expect(ids()).toEqual(["m3", "m1"]);
  await render({
    senders: ["leader"],
    live: [older, withFile("m3"), plain("m4"), withFile("m5", "peer"), withFile("m6")],
  });
  // m2 is older than the newest page; m4 has no attachment; m5 is another sender's.
  expect(ids()).toEqual(["m6", "m3", "m1"]);
  expect(searchChatMessages).toHaveBeenCalledTimes(1);
});

it("reads the newest page again for an arrival when the loaded conversation is past it", async () => {
  vi.mocked(searchChatMessages)
    .mockResolvedValueOnce(page([withFile("m1")]))
    .mockResolvedValueOnce(page([withFile("m1"), withFile("m6")]));
  // The newest message with attachments is older than all the conversation loaded.
  const loaded = [plain("m2"), plain("m3")];
  await render({ senders: ["leader"], live: loaded });
  expect(ids()).toEqual(["m1"]);
  // An ordinary message, or one from another sender, reads nothing.
  const quiet = [...loaded, plain("m4"), withFile("p5", "peer")];
  await render({ senders: ["leader"], live: quiet });
  expect(searchChatMessages).toHaveBeenCalledTimes(1);
  await render({ senders: ["leader"], live: [...quiet, withFile("m6")] });
  expect(searchChatMessages).toHaveBeenCalledTimes(2);
  expect(vi.mocked(searchChatMessages).mock.calls[1][2]).toMatchObject({ before: undefined });
  expect(ids()).toEqual(["m6", "m1"]);
  // Once the newest page reaches the conversation, arrivals join without a read.
  await render({ senders: ["leader"], live: [...quiet, withFile("m6"), withFile("m7")] });
  expect(searchChatMessages).toHaveBeenCalledTimes(2);
  expect(ids()).toEqual(["m7", "m6", "m1"]);
});

it("reads an older page asked for while the newest page is being read, once it is done", async () => {
  vi.mocked(searchChatMessages).mockResolvedValueOnce(page([withFile("m2"), withFile("m4")], true));
  await render();
  await unmount();
  let resolve!: (value: ReturnType<typeof page>) => void;
  vi.mocked(searchChatMessages)
    .mockReturnValueOnce(new Promise((done) => (resolve = done)))
    .mockResolvedValueOnce(page([withFile("m1")], false));
  await render();
  await act(async () => list.loadMore());
  expect(searchChatMessages).toHaveBeenCalledTimes(2);
  await act(async () => resolve(page([withFile("m4")], true)));
  expect(searchChatMessages).toHaveBeenCalledTimes(3);
  expect(vi.mocked(searchChatMessages).mock.calls[2][2]).toMatchObject({ before: "m2" });
  expect(ids()).toEqual(["m4", "m2", "m1"]);
});

it("shows nothing read before a sign-in changes, not even for one render", async () => {
  vi.mocked(searchChatMessages).mockResolvedValueOnce(page([withFile("m1")]));
  await render();
  expect(ids()).toEqual(["m1"]);
  vi.mocked(searchChatMessages).mockReturnValueOnce(new Promise(() => {}));
  shown.length = 0;
  await act(async () => clearAuthToken());
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.flat()).toEqual([]);
  // The list reads again under the new sign-in.
  expect(list.loading).toBe("head");
  expect(searchChatMessages).toHaveBeenCalledTimes(2);
});
