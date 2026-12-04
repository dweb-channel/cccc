// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import zhSettings from "../../../i18n/locales/zh/settings.json";
import { TrackerSettingsTab } from "./TrackerSettingsTab";

const mocks = vi.hoisted(() => ({ getTrackerSettings: vi.fn(), saveTrackerSettings: vi.fn() }));

vi.mock("../../../services/api/trackers", async (original) => ({
  ...(await original<typeof import("../../../services/api/trackers")>()),
  getTrackerSettings: mocks.getTrackerSettings,
  saveTrackerSettings: mocks.saveTrackerSettings,
}));

const i18n = createInstance();
let host: HTMLDivElement;
let root: Root;

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function renderTab(groupId = "g1") {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <TrackerSettingsTab groupId={groupId} />
      </I18nextProvider>,
    );
  });
}

function providerEl(provider: "github" | "jira") {
  const el = host.querySelector(`[data-tracker-provider="${provider}"]`);
  expect(el).not.toBeNull();
  return el!;
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await i18n
    .use(initReactI18next)
    .init({
      lng: "zh",
      resources: { zh: { settings: zhSettings } },
      interpolation: { escapeValue: false },
    });
  mocks.getTrackerSettings.mockReset();
  mocks.saveTrackerSettings.mockReset();
});

afterEach(async () => {
  if (root) {
    await act(async () => root.unmount());
  }
  host?.remove();
});

it("默认展示两行来源概览且不暴露邮箱或编辑表单", async () => {
  mocks.getTrackerSettings.mockResolvedValue({
    ok: true,
    result: {
      github_repo: "waterbang/cccc",
      jira: {
        configured: true,
        mode: "cloud",
        site: "https://acme.atlassian.net",
        email: "hidden-in-overview@acme.com",
        project: "ENG",
      },
    },
  });

  await renderTab();

  const gh = providerEl("github");
  const jira = providerEl("jira");
  expect(gh.textContent).toContain("waterbang/cccc");
  expect(gh.textContent).toContain("已配置");
  expect(jira.textContent).toContain("https://acme.atlassian.net");
  expect(jira.textContent).toContain("ENG");
  expect(jira.textContent).toContain("Jira Cloud");
  // 概览态不铺开表单，也不在 Jira 概览里平铺邮箱
  expect(host.querySelectorAll("form").length).toBe(0);
  expect(jira.textContent).not.toContain("hidden-in-overview@acme.com");
});

it("独立修改与清除 GitHub 时保留已配置的 Jira", async () => {
  const savedJira = {
    configured: true as const,
    mode: "cloud" as const,
    site: "https://acme.atlassian.net",
    email: "dev@acme.com",
    project: "ENG",
  };
  mocks.getTrackerSettings.mockResolvedValue({
    ok: true,
    result: { github_repo: "org/old", jira: savedJira },
  });
  mocks.saveTrackerSettings.mockResolvedValueOnce({
    ok: true,
    result: { github_repo: "org/new", jira: savedJira },
  });
  mocks.saveTrackerSettings.mockResolvedValueOnce({
    ok: true,
    result: { github_repo: null, jira: savedJira },
  });

  await renderTab();

  // 展开 GitHub 并修改
  await act(async () => {
    providerEl("github").querySelector<HTMLButtonElement>("button")!.click();
  });
  const repoInput = host.querySelector<HTMLInputElement>("#tracker-github-repo")!;
  await act(async () => setInputValue(repoInput, "org/new"));
  await act(async () => {
    providerEl("github")
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

  expect(mocks.saveTrackerSettings).toHaveBeenNthCalledWith(1, "g1", {
    github_repo: "org/new",
    jira: {
      site: "https://acme.atlassian.net",
      mode: "cloud",
      email: "dev@acme.com",
      project: "ENG",
      token: "",
    },
  });

  // 再次展开并清除 GitHub，Jira 仍应保留
  await act(async () => {
    providerEl("github").querySelector<HTMLButtonElement>("button")!.click();
  });
  const clearBtn = [...providerEl("github").querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === zhSettings.tracker.clear,
  )!;
  await act(async () => clearBtn.click());

  expect(mocks.saveTrackerSettings).toHaveBeenNthCalledWith(2, "g1", {
    github_repo: "",
    jira: {
      site: "https://acme.atlassian.net",
      mode: "cloud",
      email: "dev@acme.com",
      project: "ENG",
      token: "",
    },
  });
  expect(providerEl("github").textContent).toContain("未配置");
  expect(providerEl("jira").textContent).toContain("https://acme.atlassian.net");
});

it("验证 Jira Cloud/Server 切换、凭据保留语义与独立清除", async () => {
  const initialJira = {
    configured: true as const,
    mode: "cloud" as const,
    site: "https://acme.atlassian.net",
    email: "dev@acme.com",
    project: "ENG",
  };
  mocks.getTrackerSettings.mockResolvedValue({
    ok: true,
    result: { github_repo: "waterbang/cccc", jira: initialJira },
  });
  mocks.saveTrackerSettings.mockResolvedValueOnce({
    ok: true,
    result: { github_repo: "waterbang/cccc", jira: { ...initialJira, project: "OPS" } },
  });
  mocks.saveTrackerSettings.mockResolvedValueOnce({
    ok: true,
    result: { github_repo: "waterbang/cccc", jira: null },
  });

  await renderTab();

  // 展开 Jira：GitHub 概览行仍在上方可见
  await act(async () => {
    providerEl("jira").querySelector<HTMLButtonElement>("button")!.click();
  });
  expect(providerEl("github").textContent).toContain("waterbang/cccc");

  const tokenInput = host.querySelector<HTMLInputElement>("#tracker-jira-token")!;
  expect(tokenInput.required).toBe(false);
  expect(providerEl("jira").textContent).toContain(zhSettings.tracker.tokenSaved);

  // 仅修改项目键并留空令牌直接保存
  const projectInput = host.querySelector<HTMLInputElement>("#tracker-jira-project")!;
  await act(async () => setInputValue(projectInput, "OPS"));
  await act(async () => {
    providerEl("jira")
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(mocks.saveTrackerSettings).toHaveBeenNthCalledWith(1, "g1", {
    github_repo: "waterbang/cccc",
    jira: {
      site: "https://acme.atlassian.net",
      mode: "cloud",
      email: "dev@acme.com",
      project: "OPS",
      token: "",
    },
  });

  // 再次展开并修改站点，触发重新输入令牌要求
  await act(async () => {
    providerEl("jira").querySelector<HTMLButtonElement>("button")!.click();
  });
  const siteInput = host.querySelector<HTMLInputElement>("#tracker-jira-site")!;
  await act(async () => setInputValue(siteInput, "https://other.atlassian.net"));
  expect(host.querySelector<HTMLInputElement>("#tracker-jira-token")!.required).toBe(true);
  expect(providerEl("jira").textContent).toContain(zhSettings.tracker.tokenReenter);

  // 切换为 Jira Server / Data Center：邮箱隐藏，标签变为 PAT
  const serverRadio = [
    ...providerEl("jira").querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ].find((b) => b.textContent === "Jira Server / Data Center")!;
  await act(async () => serverRadio.click());
  expect(host.querySelector("#tracker-jira-email")).toBeNull();
  expect(providerEl("jira").textContent).toContain(zhSettings.tracker.pat);

  // 清除 Jira 时保留 GitHub
  const clearJiraBtn = [...providerEl("jira").querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === zhSettings.tracker.clear,
  )!;
  await act(async () => clearJiraBtn.click());
  expect(mocks.saveTrackerSettings).toHaveBeenNthCalledWith(2, "g1", {
    github_repo: "waterbang/cccc",
    jira: null,
  });
  expect(providerEl("jira").textContent).toContain("未配置");
  expect(providerEl("github").textContent).toContain("waterbang/cccc");
});

it("在保存返回 invalid_args 时显示本地化校验错误", async () => {
  mocks.getTrackerSettings.mockResolvedValue({
    ok: true,
    result: { github_repo: null, jira: null },
  });
  mocks.saveTrackerSettings.mockResolvedValue({
    ok: false,
    error: { code: "invalid_args", message: "raw error" },
  });

  await renderTab();
  await act(async () => {
    providerEl("github").querySelector<HTMLButtonElement>("button")!.click();
  });
  await act(async () => {
    providerEl("github")
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

  expect(host.querySelector('[role="alert"]')?.textContent).toBe(zhSettings.tracker.invalid);
});
