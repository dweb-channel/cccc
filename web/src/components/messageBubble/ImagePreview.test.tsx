// @vitest-environment happy-dom

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { ImagePreviewFailure } from "./ImagePreviewFailure";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe("ImagePreview fixed layout", () => {
  it("keeps the grid failure state inside the fixed preview height", () => {
    const markup = renderToStaticMarkup(
      <ImagePreviewFailure
        href="/api/v1/groups/g1/blobs/missing-image"
        downloadName="missing-image.png"
        alt="a-very-long-image-name-that-must-not-overlap.png"
        isUserMessage={false}
        isDark={false}
        layout="grid"
        height={128}
        title="Download image"
        unavailableLabel="Image preview unavailable"
        openOriginalLabel="Open the original image"
      />,
    );

    expect(markup).toContain("height:128px");
    expect(markup).toContain('download="missing-image.png"');
  });
});
