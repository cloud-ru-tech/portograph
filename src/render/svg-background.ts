/**
 * The document background of an SVG: the `background` or `background-color` of the root `<svg>` style attribute, as
 * the exports write it (docs/svg-binding-contract.md, section 1). `undefined` when the root has none. resvg does not
 * read a root CSS background, so every SVG to PNG path of the repository (the PNG writers and `scripts/png.mjs`) passes
 * this value to resvg, and none names a colour of its own.
 *
 * This module imports nothing: `scripts/png.mjs` loads the TypeScript file directly.
 */
export function svgBackground(svg: string): string | undefined {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0];
  const style = root && /\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(root);
  if (!style) return undefined;
  const declaration = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+?)\s*(?:;|$)/.exec(style[1] ?? style[2] ?? '');
  return declaration?.[1];
}
