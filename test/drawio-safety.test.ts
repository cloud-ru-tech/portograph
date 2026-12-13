import { deflateRawSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { autoLayout, parseTopology, renderAutoDrawio } from '../src/auto/index.js';
import { readDrawio } from '../src/drawio-import/model.js';
import { parseXml } from '../src/drawio-import/xml.js';

const page = (cells: string) => '<mxGraphModel><root>' + cells + '</root></mxGraphModel>';
const compressed = (encoded: string) => '<diagram>' + deflateRawSync(encoded).toString('base64') + '</diagram>';

it('reads compressed draw.io pages and bounds expansion before decoding', () => {
  expect(readDrawio(compressed(encodeURIComponent(page('<mxCell id="a"/>')))).has('a')).toBe(true);
  expect(() => readDrawio(compressed(' '.repeat(16 * 1024 * 1024 + 1)))).toThrow(/16 MiB/);
});

it('requires distinct cell IDs and an acyclic parent forest, even for disconnected cells', () => {
  expect(() => readDrawio(page('<mxCell id="a"/><mxCell id="a"/>'))).toThrow(/Duplicate/);
  expect(() => readDrawio(page('<mxCell id="a" parent="b"/><mxCell id="b" parent="a"/>'))).toThrow(/Cycle/);
  const chain = Array.from({length: 257}, (_,i) => '<mxCell id="' + i + '" parent="' + (i+1) + '"/>');
  expect(readDrawio(page(chain.slice(1).join(''))).size).toBe(256);
  for (const cells of [chain, [...chain].reverse()])
    expect(() => readDrawio(page(cells.join('')))).toThrow(/256 cells/);
});

it('checks XML nesting and consumes attributes without ignoring invalid gaps', () => {
  expect(() => parseXml('<a>'.repeat(257) + '</a>'.repeat(257))).toThrow(/256 levels/);
  expect(() => parseXml('<a x="1" x="2"/>')).toThrow(/duplicate attribute/);
  expect(() => parseXml('<a broken x="2"/>')).toThrow(/invalid attribute/);
  expect(parseXml('<a note="&amp;"  />').children[0]!.attrs.note).toBe('&');
});

const input = 'nodes: {n: []}\nlinks: []\n';
it('applies the same hyperlink policy to parsed and programmatic documents', () => {
  const doc = parseTopology(input);
  const d = autoLayout(doc).recommended.drawing;
  for (const link of ['other:sample', '  https://example.org/', 'file:document', 'not a URL']) {
    expect(() => parseTopology(input + 'meta: {link: ' + JSON.stringify(link) + '}')).toThrow(/HTTP/);
    expect(() => renderAutoDrawio(d, 'auto', {...doc, meta: {Link: link}})).toThrow(/HTTP/);
  }
  for (const link of ['https://example.org/', 'mailto:team@example.org', '#page']) {
    expect(readDrawio(renderAutoDrawio(d, 'auto', {...doc, meta: {link}})).get('0')!.attrs.link).toBe(link);
  }
});

it('keeps simple tooltip emphasis and quotes other markup as text, including localized tips', () => {
  const doc = parseTopology(input);
  const tooltip = '<b>OK</b><br/><i title="sample">x</i> & <unknown>';
  const xml = renderAutoDrawio(autoLayout(doc).recommended.drawing, 'auto', {...doc, meta: {tooltip, tooltip_en:tooltip}});
  const attrs = readDrawio(xml).get('0')!.attrs;
  expect(attrs.tooltip).toBe('<b>OK</b><br/>&lt;i title="sample"&gt;x</i> &amp; &lt;unknown&gt;');
  expect(attrs.tooltip_en).toEqual(attrs.tooltip);
});
