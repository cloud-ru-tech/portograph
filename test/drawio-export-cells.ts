/** The cells of an automatic draw.io export as a test reads them: the wrapper, the style and the geometry of each. */
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';

export const elements = (e: XmlElement, name: string) => Array.from(e.getElementsByTagName(name)) as XmlElement[];
export const read = (text: string) => new DOMParser().parseFromString(text, 'text/xml').documentElement as XmlElement;

export interface Cell {
  id: string; label: string; parent: string; attributes: Record<string, string>; style: Record<string, string>;
  geometry: { x: number; y: number; w: number; h: number; relative: boolean; offset: { x: number; y: number } };
}

/** Every vertex or every edge cell of a file, bound or bare. */
export function drawioCells(xml: string, type: 'vertex' | 'edge'): Cell[] {
  const root = read(xml);
  const bare = elements(root, 'mxCell').filter(c => c.getAttribute(type) === '1');
  return bare.map(cell => {
    const wrapper = (cell.parentNode as unknown as XmlElement).nodeName === 'object' ? cell.parentNode as unknown as XmlElement : undefined;
    const geometry = elements(cell, 'mxGeometry')[0]!, offset = elements(geometry, 'mxPoint')[0];
    const n = (e: XmlElement | undefined, key: string) => Number(e?.getAttribute(key) ?? 0);
    return {
      id: (wrapper ?? cell).getAttribute('id')!,
      label: (wrapper ? wrapper.getAttribute('label') : cell.getAttribute('value')) ?? '',
      parent: cell.getAttribute('parent')!,
      attributes: wrapper ? Object.fromEntries(Array.from({ length: wrapper.attributes.length }, (_, i) => [wrapper.attributes.item(i)!.name, wrapper.attributes.item(i)!.value])) : {},
      style: Object.fromEntries(cell.getAttribute('style')!.split(';').filter(Boolean).map(part => {
        const at = part.indexOf('=');
        return [part.slice(0, at), part.slice(at + 1)];
      })),
      geometry: { x: n(geometry, 'x'), y: n(geometry, 'y'), w: n(geometry, 'width'), h: n(geometry, 'height'),
        relative: geometry.getAttribute('relative') === '1', offset: { x: n(offset, 'x'), y: n(offset, 'y') } },
    };
  });
}

export const vertices = (xml: string): Cell[] => drawioCells(xml, 'vertex');
export const ofKind = (cells: Cell[], kind: string) => cells.filter(c => c.attributes['pg-kind'] === kind);
