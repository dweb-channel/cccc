import { describe, expect, it } from "vite-plus/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, URL as NodeURL } from "node:url";

// The selected line's colors as each theme actually paints them: our diff stylesheet over
// react-diff-view's defaults, with the theme's own background and text.
const read = (path: string) =>
  readFileSync(fileURLToPath(new NodeURL(path, import.meta.url)), "utf8");
const ours = read("./workspaceDiff.css");
const library = readFileSync(
  createRequire(import.meta.url).resolve("react-diff-view/style/index.css"),
  "utf8",
);
const appTheme = read("../../index.css");
const previewTheme = read("../../styles/previewTheme.css");

function block(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector}`);
  return css.slice(start, css.indexOf("}", start));
}

function variable(source: string, name: string): string | null {
  const match = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(source);
  return match ? match[1].trim() : null;
}

type Rgb = [number, number, number];
const hex = (value: string): Rgb => {
  const digits = value.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)) as Rgb;
};

/** A hex color, or `color-mix(in srgb, #hex N%, var(--color-bg-primary))`. */
function resolve(value: string, background: Rgb): Rgb {
  const mix = /^color-mix\(in srgb, (#[0-9a-f]{6}) (\d+)%, var\(--color-bg-primary\)\)$/i.exec(
    value,
  );
  if (mix) {
    const tint = hex(mix[1]);
    const share = Number(mix[2]) / 100;
    return tint.map((channel, i) => channel * share + background[i] * (1 - share)) as Rgb;
  }
  if (/^#[0-9a-f]{6}$/i.test(value)) return hex(value);
  throw new Error(`unresolved color ${value}`);
}

const luminance = (rgb: Rgb) => {
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

const THEMES = {
  light: block(appTheme, ":root"),
  dark: block(appTheme, ":root.dark"),
  "preview light": block(previewTheme, ':root[data-ui-style="preview"]:not(.dark)'),
  "preview dark": block(previewTheme, ':root[data-ui-style="preview"].dark'),
};

describe("a selected diff line", () => {
  it("keeps the gutter and code readable in every shipped theme", () => {
    for (const [theme, tokens] of Object.entries(THEMES)) {
      const background = hex(variable(tokens, "--color-bg-primary")!);
      const text = hex(variable(tokens, "--color-text-primary")!);
      for (const part of ["gutter", "code"]) {
        const name = `--diff-${part}-selected-background-color`;
        const painted = resolve(variable(ours, name) ?? variable(library, name)!, background);
        // WCAG AA for body text.
        expect(contrast(painted, text), `${part} in ${theme}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
