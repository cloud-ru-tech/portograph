export type * from './types.js';
export { computeGeometry, estimateLanes, channelBandSize } from './geometry.js';
export type { GeometryOptions } from './geometry.js';
export { estimateText } from './measure.js';
export type { TextMeasure, TextSize, TextStyle } from './measure.js';
export { DEFAULT_STYLE } from './style.js';
export type { GeometryStyle } from './style.js';
export { checkLabelCollisions, groupTitleCrossings } from './label-check.js';
export type { NamedLabelBox, LabelDefect } from './label-check.js';

export { placeLabels } from './place-labels.js';
export type { PlacedLabels } from './place-labels.js';
