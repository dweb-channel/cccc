import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { ActorConfigTabs } from "./ActorConfigTabs";

describe("ActorConfigTabs", () => {
  it("keeps one shared form mounted when two categories use it", () => {
    const form = <div>Shared form</div>;
    const markup = renderToStaticMarkup(
      <ActorConfigTabs
        ariaLabel="Add Agent"
        tabs={[
          { id: "managed", label: "Managed", panelId: "form", panel: form },
          { id: "web", label: "Web Model", panelId: "form", panel: form },
          { id: "existing", label: "Existing", panel: <div>Existing sessions</div> },
        ]}
        activeId="web"
        onChange={() => undefined}
      />,
    );
    expect(markup.match(/role="tabpanel"/g)).toHaveLength(2);
    expect(markup.match(/Shared form/g)).toHaveLength(1);
    expect(markup.match(/aria-controls="[^"]*-panel-form"/g)).toHaveLength(2);
    expect(markup).toMatch(/role="tabpanel" aria-labelledby="[^"]*-tab-web"/);
  });
});
