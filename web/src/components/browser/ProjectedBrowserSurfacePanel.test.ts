import { describe, expect, it } from "vite-plus/test";
import { mapContainedImagePoint } from "./projectedBrowserCoordinates";

describe("mapContainedImagePoint", () => {
  it("ignores clicks in the letterbox instead of clicking the page edge", () => {
    expect(
      mapContainedImagePoint(
        { x: 500, y: 20 },
        { left: 0, top: 0, width: 1000, height: 600 },
        { width: 1000, height: 500 },
      ),
    ).toBeNull();
  });
});
