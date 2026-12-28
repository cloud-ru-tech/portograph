/** Shared 24-unit tile geometry for automatic SVG and draw.io profile icons (R1). */
export const ICON_TILE = {
  size: 24,
  radius: 4,
  inset: 3,
  scale: 0.75,
  strokeWidth: 1.7,
} as const;

/** The tile that the SVG of a hand layout draws around an icon: `size` px wide, with a glyph that fills it but for the inset.
 * A node has a tile of 24 px, and a legend swatch one of 18 px. */
export const handIconTile = (size: number) => ({ size, radius: 2, inset: 2, scale: (size - 4) / 24, strokeWidth: 1.5 });

/** Network glyph paths, stroked on a 24-unit grid (no fill). Each silhouette stays distinct at a 12 px glyph:
 * keep features at least 3 units apart, because a 16 px tile draws one unit as half a pixel. */
export const NETWORK_ICON_PATHS: Readonly<Record<string, string>> = {
  // A round body crossed by four routing arrows that leave the centre on the diagonals.
  router: 'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M7 7l10 10M17 7L7 17M14 7h3v3M10 7H7v3M14 17h3v-3M10 17H7v-3',
  // Two opposing arrows: traffic switched both ways. No frame, so it never reads as a box.
  switch: 'M3 8h17M16 4l4 4-4 4M21 16H4M8 12l-4 4 4 4',
  // An upright chassis with two drive bays and a status light.
  server: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM8 7h8M8 11h8M10.8 17a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0',
  cloud: 'M18 10h-1.26A8 8 0 109 20h9a5 5 0 000-10z',
  default: 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z',
};

/** Every icon the model can name resolves to a glyph; an unknown name falls back to the star. */
export const iconPath = (icon: string): string =>
  NETWORK_ICON_PATHS[Object.hasOwn(NETWORK_ICON_PATHS,icon) ? icon : 'default']!;
