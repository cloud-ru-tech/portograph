/**
 * A hand export of 0.8.0 or earlier has another form than one of today. `import-drawio` reads it with the writer that wrote it.
 * The files in `form-1/` are real: exported by 248eb272, and `every-route.edited` was then edited and saved in draw.io 33.0.9.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseInput } from '../src/parse.js';
import { checkLayoutText } from '../src/layout-file/check.js';
import { stringifyLayout } from '../src/layout-file/serialize.js';
import { routeLayout } from '../src/route/index.js';
import { importDrawio } from '../src/drawio-import/index.js';
import { renderDrawio } from '../src/render/drawio.js';
import { renderFormOne } from '../src/drawio-import/form-one.js';
import * as library from '../src/index.js';
import * as browser from '../src/browser.js';

const OLD = 'test/fixtures/drawio-import/form-1', PORTS = 'test/fixtures/group-ports/import-keeps-frame-slots';
const read = (file: string) => readFileSync(file, 'utf8');
const sheets = [
  ['every-class', `${OLD}/every-class`], ['every-route', `${OLD}/every-route`], ['frame-ports', PORTS],
].map(([name, source]) => ({ name: name!, input: () => parseInput(read(`${source}.yaml`)), layout: read(`${source}.layout.yaml`), file: read(`${OLD}/${name}.drawio`) }));

describe('a hand export of 0.8.0 or earlier', () => {
  // Exact bytes: a change of the shared scene, paint, icons or measurement must not reach the frozen writer unseen.
  it.each(sheets)('$name: the frozen writer still writes the bytes of 248eb272', async ({ input, layout, file }) => {
    const doc = input(), routed = await routeLayout(doc, checkLayoutText(doc, layout).resolved!);
    expect(renderFormOne(doc, routed.geometry, routed.routes, { layout })).toBe(file);
  });

  it.each(sheets)('$name: imports with its layout and no report', async ({ input, layout, file }) => {
    expect(file).not.toContain('pg-form');
    const doc = input(), result = await importDrawio(doc, file);
    expect([result.reports, result.errors]).toEqual([[], []]);
    expect(stringifyLayout(checkLayoutText(doc, result.layout).resolved!)).toBe(stringifyLayout(checkLayoutText(doc, layout).resolved!));
  });

  it('reads the edits of a person as 0.8.0 did', async () => {
    const result = await importDrawio(sheets[1]!.input(), read(`${OLD}/every-route.edited.drawio`));
    expect(result).toEqual(JSON.parse(read(`${OLD}/every-route.edited.expected.json`)));
  });

  it('reads a file whose labels do not turn yet, and names a label that a person stopped from turning', async () => {
    const { input, layout } = sheets[1]!, doc = input(), routed = await routeLayout(doc, checkLayoutText(doc, layout).resolved!);
    const file = renderDrawio(doc, routed.geometry, routed.routes, { layout });
    expect(file.match(/labelAutoRotate=1;/g)).toHaveLength(2);
    expect(await importDrawio(doc, file)).toMatchObject({ reports: [], errors: [] });
    expect(await importDrawio(doc, file.replaceAll('labelAutoRotate=1;', ''))).toMatchObject({ reports: [], errors: [] });
    expect((await importDrawio(doc, file.replaceAll('labelAutoRotate=1;', 'labelAutoRotate=0;'))).reports)
      .toEqual(['trunk', 'pg:label:diag'].map(id => expect.stringContaining(`style ${id}: labelAutoRotate=0 in drawio`)));
  });

  it('refuses a form that it does not know', async () => {
    const later = sheets[1]!.file.replace('pg-schema="1"', 'pg-schema="1" pg-form="99"');
    await expect(importDrawio(sheets[1]!.input(), later)).rejects.toThrow('the form "99", which this version does not know');
  });

  it('is not a part of the library or of the browser entry', () => {
    expect(Object.keys({ ...library, ...browser }).filter(name => /form/i.test(name))).toEqual([]);
  });
});
