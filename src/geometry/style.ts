/** Sizes in pixels that the geometry step uses. These are not layout rules: they do not decide a position. */
export interface GeometryStyle {
  nodeFont: { fontSize: number; lineHeight: number; weight?: 400 | 700 };
  portFont: { fontSize: number; lineHeight: number; weight?: 400 | 700 };
  groupFont: { fontSize: number; lineHeight: number; weight?: 400 | 700 };
  descriptionFont: { fontSize: number; lineHeight: number; weight?: 400 | 700 };
  /** Space between the label and the description. */
  descriptionGap: number;
  /** Space between the icon and the text block in a card. */
  iconGap: number;
  dotRadius: number;
  nodePadX: number;
  nodePadY: number;
  minNodeWidth: number;
  minNodeHeight: number;
  /** Height reserved above the label when the node has an icon. */
  iconSize: number;
  /** Minimum distance between two attachment points on one side. */
  portPitch: number;
  /** Space between a port label and the next thing. */
  portLabelGap: number;
  /** Distance from a frame line to the next frame line or to the content. */
  framePad: number;
  /** Distance between two lanes, and between a lane and the edge of the lane region. */
  laneGap: number;
  /** Size of a channel that has no lanes and no frames. */
  minChannel: number;
  /**
   * Size of an empty track (a row or column with no node cell): the unit of space that an author adds with empty
   * tracks. Default 64: the height of a node with an icon and one label line. A span or a group label can still grow it.
   */
  emptyTrack: number;
}

export const DEFAULT_STYLE: GeometryStyle = {
  nodeFont: { fontSize: 12, lineHeight: 16, weight: 700 },
  portFont: { fontSize: 10, lineHeight: 12 },
  groupFont: { fontSize: 16, lineHeight: 20, weight: 700 },
  descriptionFont: { fontSize: 10, lineHeight: 13 },
  descriptionGap: 2,
  iconGap: 8,
  dotRadius: 5,
  nodePadX: 12,
  nodePadY: 8,
  minNodeWidth: 80,
  minNodeHeight: 40,
  iconSize: 32,
  portPitch: 16,
  portLabelGap: 6,
  framePad: 20,
  laneGap: 10,
  minChannel: 24,
  emptyTrack: 64,
};

/** Canvas decorations share measured sizes across SVG, PNG and drawio. */
export const LEGEND_STYLE = { fontSize: 12, swatch: 24, labelGap: 8, entryGap: 16, rowStep: 32, margin: 12 } as const;
