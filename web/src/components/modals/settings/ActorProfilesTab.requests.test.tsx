// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ActorProfilesTab } from "./ActorProfilesTab";
import type { ActorProfile } from "../../../types";

const fixture = vi.hoisted(() => ({
  keys: vi.fn(),
  save: vi.fn(),
  env: vi.fn(),
  profiles: vi.fn(),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../services/api", () => ({
  fetchProfilePrivateEnvKeys: fixture.keys,
  saveProfile: fixture.save,
  updateProfilePrivateEnv: fixture.env,
  fetchWebAccessSession: vi.fn(async () => ({ ok: true, result: {} })),
  listProfiles: fixture.profiles,
}));
vi.mock("../../CapabilityPicker", () => ({ CapabilityPicker: () => null }));
vi.mock("../../SelectCombobox", () => ({ SelectCombobox: () => null }));
vi.mock("../RuntimeSelector", () => ({
  RuntimeSelector: ({
    value,
    allowedRuntimes,
    runtimeMode,
    onChange,
  }: {
    value: string;
    allowedRuntimes?: readonly string[];
    runtimeMode: string;
    onChange(value: string): void;
  }) => (
    <select
      aria-label="profile-runtime"
      value={value}
      data-runtime-mode={runtimeMode}
      onChange={(event) => onChange(event.target.value)}
    >
      {(allowedRuntimes || ["codex", "kimi", "auggie", "pi", "chatgpt_dots"]).map((runtime) => (
        <option key={runtime} value={runtime}>
          {runtime}
        </option>
      ))}
    </select>
  ),
}));
vi.mock("../AcpRuntimeMode", () => ({ AcpRuntimeMode: () => null }));
function profile(id: string): ActorProfile {
  return {
    id,
    revision: 1,
    name: id,
    runtime: "codex",
    command: "",
    submit: "enter",
  } as ActorProfile;
}
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const metadata = (key: string) => ({
  ok: true,
  result: { keys: [key], masked_values: { [key]: "synthetic-mask" } },
});
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fixture.keys.mockReset().mockResolvedValue(metadata("CURRENT_KEY"));
  fixture.save.mockReset().mockResolvedValue({ ok: true, result: { profile: profile("B") } });
  fixture.env.mockReset().mockResolvedValue({ ok: true, result: {} });
  fixture.profiles.mockReset().mockResolvedValue({ ok: true, result: { profiles: [] } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const render = (id: string | null, nonce: number) =>
  act(async () =>
    root.render(
      <ActorProfilesTab
        isDark={false}
        isActive
        scope="global"
        editorOnly
        editorRequest={{ nonce, ...(id ? { profile: profile(id) } : {}) }}
      />,
    ),
  );
const dialog = () => document.querySelector('[role="dialog"]')!;
it("edits and saves a Dots Profile without loading, copying or writing private credentials", async () => {
  const dotsProfile = { ...profile("dots-profile"), runtime: "chatgpt_dots", command: "" };
  await act(async () =>
    root.render(
      <ActorProfilesTab
        isDark={false}
        isActive
        scope="global"
        editorOnly
        editorRequest={{ nonce: 1, profile: dotsProfile }}
      />,
    ),
  );
  expect(fixture.keys).not.toHaveBeenCalled();
  expect(dialog().textContent).not.toContain("actorProfiles.secrets");
  await act(async () =>
    [...dialog().querySelectorAll("button")]
      .find((button) => button.textContent === "common:save")!
      .click(),
  );
  expect(fixture.save).toHaveBeenCalledWith(
    expect.objectContaining({ runtime: "chatgpt_dots", command: "", env: {} }),
    1,
  );
  expect(fixture.env).not.toHaveBeenCalled();
  expect(JSON.stringify(fixture.save.mock.calls)).not.toContain("actor_token");
});
it("distinguishes native, ACP and RPC Profiles in the management list", async () => {
  fixture.profiles.mockResolvedValue({
    ok: true,
    result: {
      profiles: [
        { ...profile("native"), runtime: "kimi", runtime_mode: "default", name: "Shared name" },
        { ...profile("controlled"), runtime: "kimi", runtime_mode: "acp", name: "Shared name" },
        { ...profile("rpc"), runtime: "pi", runtime_mode: "default", name: "Shared name" },
      ],
    },
  });
  await act(async () => root.render(<ActorProfilesTab isDark={false} isActive scope="global" />));
  expect(host.textContent).toContain("Kimi Code · TUI");
  expect(host.textContent).toContain("Kimi Code · ACP");
  expect(host.textContent).toContain("Pi · RPC");
});
it("saves Voice Profiles with the control mode offered by each runtime", async () => {
  for (const [runtime, savedMode, shownMode] of [
    ["pi", undefined, "default"],
    ["kimi", "acp", "acp"],
    ["auggie", "acp", "acp"],
    ["kiro", "acp", "acp"],
    ["hermes", "acp", "acp"],
    ["droid", "acp", "acp"],
  ] as const) {
    fixture.save.mockClear();
    await act(async () =>
      root.render(
        <ActorProfilesTab
          key={runtime}
          isDark={false}
          isActive
          scope="global"
          editorOnly
          structuredOnly
          editorRequest={{ nonce: 1, profile: profile("A") }}
        />,
      ),
    );
    const selector = dialog().querySelector<HTMLSelectElement>(
      'select[aria-label="profile-runtime"]',
    )!;
    expect(
      [...selector.options].map((option) => option.value),
      runtime,
    ).toContain(runtime);
    await act(async () => {
      selector.value = runtime;
      selector.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(selector.dataset.runtimeMode, runtime).toBe(shownMode);
    await act(async () =>
      [...dialog().querySelectorAll("button")]
        .find((button) => button.textContent === "common:save")!
        .click(),
    );
    expect(fixture.save.mock.calls[0][0].runtime, runtime).toBe(runtime);
    expect(fixture.save.mock.calls[0][0].runtime_mode, runtime).toBe(savedMode);
    expect(fixture.save.mock.calls[0][0].id, runtime).toBe("A");
  }
});
const input = (value: string) =>
  act(async () => {
    const field = dialog().querySelector(
      'textarea[placeholder="actorProfiles.setSecretsPlaceholder"]',
    )!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      field,
      value,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

it.each(["response", "rejection", "validation"])(
  "keeps the same editor's pending credential metadata after a save %s failure",
  async (failure) => {
    const keys = deferred();
    fixture.keys.mockReturnValueOnce(keys.promise);
    if (failure === "rejection")
      fixture.save.mockRejectedValueOnce(new Error("Synthetic save failed"));
    else
      fixture.save.mockResolvedValueOnce({
        ok: false,
        error: { code: "fixture_failure", message: "Synthetic save failed" },
      });
    await render("A", 1);
    const draft = failure === "validation" ? "INVALID_WITHOUT_EQUALS" : "DRAFT_SETTING=synthetic";
    await input(draft);
    await act(async () =>
      [...dialog().querySelectorAll("button")]
        .find((element) => element.textContent === "common:save")!
        .click(),
    );
    expect(fixture.save).toHaveBeenCalledTimes(failure === "validation" ? 0 : 1);
    expect(fixture.env).not.toHaveBeenCalled();
    await act(async () => keys.resolve(metadata("STORED_KEY")));
    expect(dialog().textContent).toContain("STORED_KEY");
    expect(dialog().textContent).not.toContain("actorProfiles.noSecrets");
    expect(dialog().querySelector('[title="STORED_KEY=synthetic-mask"]')).not.toBeNull();
    expect(dialog().querySelector("textarea")!.value).toBe(draft);
    expect(
      [...dialog().querySelectorAll<HTMLButtonElement>("button")].find(
        (element) => element.textContent === "common:save",
      )!.disabled,
    ).toBe(false);
  },
);

it("closes an unchanged editor from outside at once, before any request answers", async () => {
  const outside = () =>
    act(async () => {
      dialog()
        .querySelector(".glass-overlay")!
        .dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
  // A blank new editor loads nothing, so no later update recomputes the check.
  await render(null, 1);
  await outside();
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  // A replacement whose secrets are still loading is unchanged as it opens.
  const pending = deferred();
  fixture.keys.mockReturnValue(pending.promise);
  await render("A", 2);
  await render("B", 3);
  await outside();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => pending.resolve(metadata("LATE_KEY")));
});
