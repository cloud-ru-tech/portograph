import type { LayoutModel } from '../src/model/layout.js';

export function layoutHash(api: { serializeLayoutModel(model: LayoutModel): string }, model: LayoutModel): string;
