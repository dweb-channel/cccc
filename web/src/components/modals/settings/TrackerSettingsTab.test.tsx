// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import zhSettings from "../../../i18n/locales/zh/settings.json";
import { TrackerSettingsTab } from "./TrackerSettingsTab";

const mocks = vi.hoisted(() => ({ request: vi.fn() }));

vi.mock("../../../services/api/base", async (original) => ({
  ...(await original<typeof import("../../../services/api/base")>()),
  apiJson: mocks.request,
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
  mocks.request.mockReset();
});

afterEach(async () => {
  if (root) {
    await act(async () => root.unmount());
  }
  host?.remove();
});

it("默认展示两行来源概览且不暴露邮箱或编辑表单", async () => {
  mocks.request.mockResolvedValue({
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
  expect(host.querySelectorAll("form").length).toBe(0);
  expect(jira.textContent).not.toContain("hidden-in-overview@acme.com");
});

it("保存与清除 GitHub 时通过真实 API 层仅发送 github_repo 字段", async () => {
  const savedJira = {
    configured: true as const,
    mode: "cloud" as const,
    site: "https://acme.atlassian.net",
    email: "dev@acme.com",
    project: "ENG",
  };
  mocks.request
    .mockResolvedValueOnce({ ok: true, result: { github_repo: "org/old", jira: savedJira } })
    .mockResolvedValueOnce({ ok: true, result: { github_repo: "org/new", jira: savedJira } })
    .mockResolvedValueOnce({ ok: true, result: { github_repo: null, jira: savedJira } });

  await renderTab();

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

  const saveBody = JSON.parse(mocks.request.mock.calls[1][1].body);
  expect(saveBody).toEqual({ github_repo: "org/new" });
  expect("jira" in saveBody).toBe(false);

  await act(async () => {
    providerEl("github").querySelector<HTMLButtonElement>("button")!.click();
  });
  const clearBtn = [...providerEl("github").querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === zhSettings.tracker.clear,
  )!;
  await act(async () => clearBtn.click());

  const clearBody = JSON.parse(mocks.request.mock.calls[2][1].body);
  expect(clearBody).toEqual({ github_repo: null });
  expect("jira" in clearBody).toBe(false);
  expect(providerEl("github").textContent).toContain("未配置");
  expect(providerEl("jira").textContent).toContain("https://acme.atlassian.net");
});

it("交错修改时仅发送变更侧字段，保留另一侧外部更新且不重送凭据", async () => {
  // 模拟服务端真实存储状态，允许外部协作者在页面加载后修改另一侧配置
  const serverState: {
    github_repo: string | null;
    jira: {
      configured: true;
      mode: "cloud" | "server";
      site: string;
      email: string;
      project: string;
      secretToken: string;
    } | null;
  } = {
    github_repo: "org/initial",
    jira: {
      configured: true,
      mode: "cloud",
      site: "https://acme.atlassian.net",
      email: "dev@acme.com",
      project: "ENG",
      secretToken: "external-secret-token",
    },
  };

  mocks.request.mockImplementation(
    async (_path: string, init?: { method?: string; body?: string }) => {
      if (!init?.method || init.method === "GET") {
        return {
          ok: true,
          result: {
            github_repo: serverState.github_repo,
            jira: serverState.jira
              ? {
                  configured: true,
                  mode: serverState.jira.mode,
                  site: serverState.jira.site,
                  email: serverState.jira.email,
                  project: serverState.jira.project,
                }
              : null,
          },
        };
      }
      const patch = JSON.parse(init.body ?? "{}");
      // 严格按服务端协议：仅当键存在时才更新对应字段，省略键保留服务端最新值
      if ("github_repo" in patch) {
        serverState.github_repo = patch.github_repo;
      }
      if ("jira" in patch) {
        if (patch.jira === null) {
          serverState.jira = null;
        } else {
          serverState.jira = {
            configured: true,
            mode: patch.jira.mode,
            site: patch.jira.site,
            email: patch.jira.email ?? "",
            project: patch.jira.project,
            secretToken: patch.jira.token || serverState.jira?.secretToken || "",
          };
        }
      }
      return {
        ok: true,
        result: {
          github_repo: serverState.github_repo,
          jira: serverState.jira
            ? {
                configured: true,
                mode: serverState.jira.mode,
                site: serverState.jira.site,
                email: serverState.jira.email,
                project: serverState.jira.project,
              }
            : null,
        },
      };
    },
  );

  await renderTab();

  // 外部协作者此时将服务端 Jira 更新为 CORE 并更换了密钥
  serverState.jira = {
    configured: true,
    mode: "cloud",
    site: "https://acme.atlassian.net",
    email: "dev@acme.com",
    project: "CORE",
    secretToken: "rotated-by-peer",
  };

  // 当前页仅修改并保存 GitHub：不得携带旧 Jira 快照覆盖服务端 CORE
  await act(async () => {
    providerEl("github").querySelector<HTMLButtonElement>("button")!.click();
  });
  await act(async () =>
    setInputValue(host.querySelector<HTMLInputElement>("#tracker-github-repo")!, "org/mine"),
  );
  await act(async () => {
    providerEl("github")
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

  const ghPutBody = JSON.parse(mocks.request.mock.calls[1][1].body);
  expect(ghPutBody).toEqual({ github_repo: "org/mine" });
  expect("jira" in ghPutBody).toBe(false);
  expect(serverState.jira?.project).toBe("CORE");
  expect(serverState.jira?.secretToken).toBe("rotated-by-peer");
  expect(providerEl("jira").textContent).toContain("CORE");

  // 外部协作者此时又将服务端 GitHub 更新为 org/external
  serverState.github_repo = "org/external";

  // 当前页仅修改 Jira 项目键并留空令牌保存：不得携带旧 GitHub 快照，且不重送凭据
  await act(async () => {
    providerEl("jira").querySelector<HTMLButtonElement>("button")!.click();
  });
  await act(async () =>
    setInputValue(host.querySelector<HTMLInputElement>("#tracker-jira-project")!, "OPS"),
  );
  await act(async () => {
    providerEl("jira")
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });

  const jiraPutBody = JSON.parse(mocks.request.mock.calls[2][1].body);
  expect("github_repo" in jiraPutBody).toBe(false);
  expect(jiraPutBody.jira.token).toBe("");
  expect(serverState.github_repo).toBe("org/external");
  expect(serverState.jira?.secretToken).toBe("rotated-by-peer");
  expect(providerEl("github").textContent).toContain("org/external");
});

it("验证 Jira Cloud/Server 切换、凭据保留语义与独立清除", async () => {
  const initialJira = {
    configured: true as const,
    mode: "cloud" as const,
    site: "https://acme.atlassian.net",
    email: "dev@acme.com",
    project: "ENG",
  };
  mocks.request
    .mockResolvedValueOnce({
      ok: true,
      result: { github_repo: "waterbang/cccc", jira: initialJira },
    })
    .mockResolvedValueOnce({
      ok: true,
      result: { github_repo: "waterbang/cccc", jira: { ...initialJira, project: "OPS" } },
    })
    .mockResolvedValueOnce({ ok: true, result: { github_repo: "waterbang/cccc", jira: null } });

  await renderTab();

  await act(async () => {
    providerEl("jira").querySelector<HTMLButtonElement>("button")!.click();
  });
  expect(providerEl("github").textContent).toContain("waterbang/cccc");

  const tokenInput = host.querySelector<HTMLInputElement>("#tracker-jira-token")!;
  expect(tokenInput.required).toBe(false);
  expect(providerEl("jira").textContent).toContain(zhSettings.tracker.tokenSaved);

  const projectInput = host.querySelector<HTMLInputElement>("#tracker-jira-project")!;
  await act(async () => setInputValue(projectInput, "OPS"));
  await act(async () => {
    providerEl("jira")
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  const jiraUpdateBody = JSON.parse(mocks.request.mock.calls[1][1].body);
  expect(jiraUpdateBody).toEqual({
    jira: {
      site: "https://acme.atlassian.net",
      mode: "cloud",
      email: "dev@acme.com",
      project: "OPS",
      token: "",
    },
  });
  expect("github_repo" in jiraUpdateBody).toBe(false);

  await act(async () => {
    providerEl("jira").querySelector<HTMLButtonElement>("button")!.click();
  });
  const siteInput = host.querySelector<HTMLInputElement>("#tracker-jira-site")!;
  await act(async () => setInputValue(siteInput, "https://other.atlassian.net"));
  expect(host.querySelector<HTMLInputElement>("#tracker-jira-token")!.required).toBe(true);
  expect(providerEl("jira").textContent).toContain(zhSettings.tracker.tokenReenter);

  const serverRadio = [
    ...providerEl("jira").querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ].find((b) => b.textContent === "Jira Server / Data Center")!;
  await act(async () => serverRadio.click());
  expect(host.querySelector("#tracker-jira-email")).toBeNull();
  expect(providerEl("jira").textContent).toContain(zhSettings.tracker.pat);

  const clearJiraBtn = [...providerEl("jira").querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === zhSettings.tracker.clear,
  )!;
  await act(async () => clearJiraBtn.click());
  const jiraClearBody = JSON.parse(mocks.request.mock.calls[2][1].body);
  expect(jiraClearBody).toEqual({ jira: null });
  expect("github_repo" in jiraClearBody).toBe(false);
  expect(providerEl("jira").textContent).toContain("未配置");
  expect(providerEl("github").textContent).toContain("waterbang/cccc");
});

it("在保存返回 invalid_args 时显示本地化校验错误", async () => {
  mocks.request
    .mockResolvedValueOnce({ ok: true, result: { github_repo: null, jira: null } })
    .mockResolvedValueOnce({ ok: false, error: { code: "invalid_args", message: "raw error" } });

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
