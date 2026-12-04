import { createInstance } from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import actorsEn from "../../i18n/locales/en/actors.json";
import { ActorConfigModal } from "./ActorConfigModal";
import { ActorSecretManager } from "./ActorSecretManager";
import { emptyActorSecretChanges, setActorSecretClearAll } from "./actorSecretManagerModel";

const i18n = createInstance();

beforeAll(async () => {
  await i18n
    .use(initReactI18next)
    .init({
      lng: "en",
      fallbackLng: "en",
      defaultNS: "actors",
      resources: { en: { actors: actorsEn } },
      interpolation: { escapeValue: false },
    });
});

function renderManager(
  clearAll = false,
  loading = false,
  keysLoadFailed = false,
  keys = ["OPENAI_API_KEY", "A_VERY_LONG_ENVIRONMENT_VARIABLE_NAME"],
) {
  const changes = setActorSecretClearAll(emptyActorSecretChanges(), clearAll);
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <ActorSecretManager
        keys={keys}
        masks={{ OPENAI_API_KEY: "sk-******1234" }}
        changes={changes}
        loading={loading}
        keysLoadFailed={keysLoadFailed}
        onRefresh={() => undefined}
        onChangesChange={() => undefined}
      />
    </I18nextProvider>,
  );
}

function clearAllButton(markup: string) {
  return (
    [...markup.matchAll(/<button\b[^>]*>.*?<\/button>/gs)]
      .map(([button]) => button)
      // The shared Button keeps its label in a span so the press can sink it.
      .find((button) => /Clear all(?:<\/span>)?<\/button>/.test(button))
  );
}

describe("ActorSecretManager", () => {
  it("only offers variable mutations for a loaded list and makes a pending clear undoable", () => {
    const ready = renderManager();
    const pending = renderManager(true);
    for (const action of ["Update OPENAI_API_KEY", "Remove OPENAI_API_KEY"]) {
      expect(ready).toContain(`aria-label="${action}"`);
      expect(pending).not.toContain(`aria-label="${action}"`);
    }
    for (const page of [ready, pending])
      expect(page).toContain('aria-label="Refresh configured keys"');
    expect(ready).toContain("A_VERY_LONG_ENVIRONMENT_VARIABLE_NAME");
    expect(pending).toContain("All variables will be cleared when you save.");
    expect(pending).toContain("Undo");
    const loading = renderManager(false, true);
    expect(loading).toContain("Loading variables…");
    expect(loading).not.toContain("No variables configured.");
    expect(loading).toMatch(/<button[^>]*disabled=""[^>]*>.*Add variable/s);
    for (const failed of [false, true]) {
      const markup = renderManager(false, false, failed, []);
      expect(clearAllButton(markup), failed ? "load failed" : "empty list").toContain(
        'disabled=""',
      );
    }
  });
});

describe("ActorConfigModal secret manager integration", () => {
  it("uses the same always-visible advanced tabs in create mode", () => {
    const markup = renderToStaticMarkup(
      <I18nextProvider i18n={i18n}>
        <ActorConfigModal
          mode="create"
          isOpen
          isDark={false}
          busy=""
          hasForeman={false}
          suggestedActorId="actor-1"
          actorId=""
          onChangeActorId={() => undefined}
          role="peer"
          onChangeRole={() => undefined}
          useProfile={false}
          onChangeUseProfile={() => undefined}
          profileId=""
          onChangeProfileId={() => undefined}
          runtimes={[]}
          runtime="codex"
          onChangeRuntime={() => undefined}
          command="codex"
          onChangeCommand={() => undefined}
          useDefaultCommand
          onChangeUseDefaultCommand={() => undefined}
          secretsSetText=""
          onChangeSecretsSetText={() => undefined}
          capabilityAutoloadText=""
          onChangeCapabilityAutoloadText={() => undefined}
          actorNotes=""
          onChangeActorNotes={() => undefined}
          actorProfiles={[]}
          actorProfilesBusy={false}
          onSaveAsProfile={() => undefined}
          error=""
          onChangeError={() => undefined}
          canSubmit
          submitDisabledReason=""
          onCreate={() => true}
          onCancel={() => undefined}
        />
      </I18nextProvider>,
    );

    expect(markup).toContain('role="tablist"');
    expect(markup).toContain("Environment variables");
    expect(markup).not.toContain("<summary");
  });
});
