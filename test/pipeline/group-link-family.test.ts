import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, render, score } from '../../src/index.js';
import { resolve } from '../../src/internal.js';
import type { LayoutModel } from '../../src/index.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import { pathBends } from '../../src/layout/objective.js';
import { serializeLayoutModel } from '../../src/model/model.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { sortKeys } from './sorted-layout-save-fixture.js';

const fixture = (name: string): string =>
  readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const run = (yaml: string): Promise<LayoutModel> =>
  layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });

const doc = fixture('a-group-link-keeps-its-family');

describe('routed group-link members that end on a bar', () => {
  it.each([{ bars: 4, suffix: '' }, { bars: 4, suffix: '-reversed' }, { bars: 3, suffix: '' }])(
    'pins every member drop with $bars bars $suffix', async ({ bars, suffix }) => {
      const fixtureText = fixture(`a-complete-bar-group-keeps-its-drops${suffix}`);
      const yaml = bars === 4 ? fixtureText : fixtureText.split('\n')
        .filter(line => !line.startsWith('  S4:') && !line.includes('from: S4,')).join('\n');
      let routeAttempts = 0;
      const model = await layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: () => {
        routeAttempts++;
        return createAvoidAttempt();
      } });
      const count = 4 * bars;
      expect(model.groupLinks).toHaveLength(1);
      const record = model.groupLinks[0]!;
      expect(record).toMatchObject({ groups: ['spines', 'leaves'], layer: 'routed' });
      expect(record.members).toHaveLength(count);
      expect(record.members).toEqual(model.links.map(link => link.id));
      expect(model.diagnostics).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'ROUTE_UNSUPPORTED' }),
      ]));

      const ordered = suffix === '' ? ['S1', 'S2', 'S3', 'S4'].slice(0, bars) : ['S4', 'S3', 'S2', 'S1'];
      const boxes = ordered.map(id => model.nodes[id]!.bounds!);
      expect(boxes.map(box => box.y)).toEqual(boxes.map(box => box.y).sort((a, b) => a - b));
      expect(new Set(boxes.map(box => `${box.x}:${box.width}`)).size).toBe(1);
      for (const link of model.links) {
        expect(link.groupLink).toBe(record.id);
        expect(link.layer).toBe('routed');
        expect(link.path?.fixed).toBe(true);
        expect(pathBends(link)).toBe(0);
        const crossed = ordered.slice(ordered.indexOf(link.attachments!.from.node) + 1);
        const owners = model.barDrops.filter(drop => drop.link === link.id).map(drop => drop.owner);
        expect(owners).toEqual(crossed.length === 0 ? [link.owner]
          : crossed.map(node => ({ kind: 'barCross', node, link: link.id })));
      }
      expect(model.barMemberDrops).toEqual([{ groupLink: record.id }]);
      expect(routeAttempts).toBe(0);
      expect(model.removedLinks ?? []).toEqual([]);
      expect(score(model).snapshot.passed).toBe(true);
      // A saved layout replays the same bar geometry and keeps the record.
      const restored = restoreLayoutModel(sortKeys(serializeLayoutModel(model)));
      expect(restored.barDrops).toEqual(model.barDrops);
      expect(restored.groupLinks).toEqual(model.groupLinks);
    }, 60000);
});

const barMembers = (name: string): string =>
  readFileSync(new URL(`../fixtures/bar-members/${name}.yaml`, import.meta.url), 'utf8');

/**
 * Field ticket 61, review. A group-link member takes a straight bar drop only when 7d can hold all that the drop needs. Otherwise 7d
 * declines the whole group-link by name, and its members keep the routed fallback they had before the ticket.
 */
describe('a group-link that 7d declines keeps its routed members', () => {
  const cases = [
    { name: 'peers-on-the-bar-sub-tier', text: barMembers, reasons: ['same-sub-tier'] },
    { name: 'peers-in-a-flank-of-the-bars', text: barMembers, reasons: ['flank'] },
    { name: 'bar-ports-face-away-from-the-peers', text: barMembers, reasons: ['opposite-face'] },
    { name: 'two-bar-stacks-on-one-sub-tier', text: barMembers, reasons: ['sibling', 'sibling'] },
    { name: 'a-lateral-peer-port-keeps-the-group-link-route', text: fixture, reasons: ['lateral-end'] },
    { name: 'a-labelled-group-link-keeps-its-route', text: fixture, reasons: ['labelled'] },
    { name: 'two-bar-stacks-on-consecutive-sub-tiers-keep-their-routes', text: fixture, reasons: ['transit', 'lane'] },
  ] as const;
  it.each(cases.flatMap(item => ['', '-reversed'].map(suffix => ({ ...item, suffix }))))('$name$suffix: $reasons', async ({ name, text, reasons, suffix }) => {
    const model = await run(text(`${name}${suffix}`));
    const records = [...model.groupLinks].sort((a, b) => a.id < b.id ? -1 : 1);
    expect(records).toHaveLength(reasons.length);
    expect(model.barMemberDrops).toEqual(records.map((record, index) => ({ groupLink: record.id, declined: expect.objectContaining({ reason: reasons[index] }) })));
    const members = new Set(records.flatMap(record => record.members));
    expect(model.barDrops.filter(drop => members.has(drop.link))).toEqual([]);
    for (const link of model.links) expect(records.map(record => record.id)).toContain(link.groupLink);
    const restored = restoreLayoutModel(sortKeys(serializeLayoutModel(model)));
    expect(restored.barMemberDrops).toEqual(model.barMemberDrops);
  }, 60000);

  it.each(['', '-reversed'])('keeps each bar name clear of the member drops that cross it%s', async suffix => {
    const model = await run(fixture(`a-bar-name-stands-clear-of-the-member-drops${suffix}`));
    expect(model.barMemberDrops).toEqual([{ groupLink: model.groupLinks[0]!.id }]);
    for (const link of model.links) {
      expect(link.path?.fixed).toBe(true);
      expect(pathBends(link)).toBe(0);
    }
    const { counters } = score(model).snapshot;
    expect(counters.linkOverForeignName).toBe(0);
    expect(counters.removedLinks).toBe(0);
    // Every drop column stays off the icon and the name of each bar it crosses, by the stroke half-width and the clearance.
    const content = model.groups.spines!.nodes.flatMap(id => [
      ...model.labels.filter(label => label.role === 'node' && label.owner.kind === 'node' && label.owner.id === id).map(label => ({ id, box: label.bounds! })),
      { id, box: model.nodes[id]!.icon!.bounds }]);
    const stack = model.groups.spines!.nodes;
    for (const link of model.links) for (const { id, box } of content) {
      // The leaves stand below, so a drop crosses only the bars after its own in the stack.
      if (stack.indexOf(id) <= stack.indexOf(link.attachments!.from.node)) continue;
      const x = link.path!.segments[0]!.from.x;
      expect(x + 1 <= box.x || x - 1 >= box.x + box.width).toBe(true);
    }
  }, 60000);

  it('names the first member by link id, whatever the link order (R3)', async () => {
    const [plain, reversed] = await Promise.all(['', '-reversed'].map(suffix => run(fixture(`a-labelled-group-link-keeps-its-route${suffix}`))));
    expect(plain!.barMemberDrops).toEqual(reversed!.barMemberDrops);
  }, 60000);
});

describe('the 7d record of group-link bar drops in a saved layout', () => {
  const saved = async (name: string): Promise<Record<string, unknown> & { barMemberDrops?: unknown[]; links: { id: string; path?: unknown }[]; stage: string }> =>
    JSON.parse(serializeLayoutModel(await run(fixture(name))));

  it('reads an absent record at or after 7d as no member drop, so a save written before ticket 61 restores', async () => {
    const save = await saved('a-labelled-group-link-keeps-its-route');
    delete save.barMemberDrops;
    expect(restoreLayoutModel(JSON.stringify(save)).barMemberDrops).toBeUndefined();
  }, 60000);

  it('refuses a save whose drops lost their record, or whose record lost a drop', async () => {
    const save = await saved('a-complete-bar-group-keeps-its-drops');
    expect(() => restoreLayoutModel(JSON.stringify({ ...save, barMemberDrops: undefined }))).toThrow(/claims a region rule fixed it/);
    const cut = structuredClone(save);
    delete cut.links.find(link => link.path !== undefined)!.path;
    expect(() => restoreLayoutModel(JSON.stringify(cut))).toThrow();
  }, 60000);

  it('refuses a forged decision', async () => {
    const save = await saved('a-complete-bar-group-keeps-its-drops');
    const declined = { ...save, barMemberDrops: [{ groupLink: 'group-link-1', declined: { reason: 'labelled', link: 'drop-S1-L1' } }] };
    expect(() => restoreLayoutModel(JSON.stringify(declined))).toThrow(/forged/);
    const named = { ...save, barMemberDrops: [{ groupLink: 'group-link-1', declined: { reason: 'bar-name', link: 'drop-S4-L1', bar: 'S1' } }] };
    expect(() => restoreLayoutModel(JSON.stringify(named))).toThrow(/forged/);
    const sibling = { ...save, barMemberDrops: [{ groupLink: 'group-link-1', declined: { reason: 'sibling', link: 'drop-S1-L1', group: 'leaves' } }] };
    expect(() => restoreLayoutModel(JSON.stringify(sibling))).toThrow(/forged/);
    // A dropless save with a declined record whose facts do not hold (review of field ticket 61, finding 3).
    const routed = await saved('a-labelled-group-link-keeps-its-route');
    const wrong = { ...routed, barMemberDrops: [{ groupLink: 'group-link-1', declined: { reason: 'labelled', link: 'link-2' } }] };
    expect(() => restoreLayoutModel(JSON.stringify(wrong))).toThrow(/forged/);
    const lane = { ...routed, barMemberDrops: [{ groupLink: 'group-link-1', declined: { reason: 'lane', link: 'link-1', lane: 'lane:"link-1":1' } }] };
    expect(() => restoreLayoutModel(JSON.stringify(lane))).toThrow(/forged/);
    const taken = await saved('a-labelled-group-link-keeps-its-route');
    expect(() => restoreLayoutModel(JSON.stringify({ ...taken, barMemberDrops: [{ groupLink: 'group-link-1' }] }))).toThrow(/forged/);
    expect(() => restoreLayoutModel(JSON.stringify({ ...taken, barMemberDrops: [] }))).toThrow(/forged/);
  }, 60000);

  it('refuses the record before stage 7d', async () => {
    const save = await saved('a-labelled-group-link-keeps-its-route');
    expect(() => restoreLayoutModel(JSON.stringify({ ...save, stage: 'centre' }))).toThrow();
    const early = JSON.parse(serializeLayoutModel(resolve(parse(fixture('a-labelled-group-link-keeps-its-route')))));
    expect(() => restoreLayoutModel(JSON.stringify({ ...early, barMemberDrops: save.barMemberDrops }))).toThrow(/requires stage bars/);
  }, 60000);
});

/**
 * Stress ticket 23. `recordAggregations` used to set `layer: 'routed'` on every member of a
 * group-link, so the complete bipartite flow-class set the overlay family exists for was the one
 * set that never reached the overlay layer. Aggregation says how many lines stand for a set; the
 * class still says on which layer they are drawn.
 */
describe('a group-link is drawn on its members\' own family layer', () => {
  it('keeps a complete flow-class set overlay, in the model and in the SVG', async () => {
    const model = await run(doc);
    expect(model.groupLinks).toHaveLength(1);
    const record = model.groupLinks[0]!;
    expect(record).toMatchObject({ groups: ['north', 'south'], layer: 'overlay' });
    expect(record.members).toHaveLength(4);

    const members = model.links.filter(link => link.groupLink === record.id);
    expect(members.map(link => link.id)).toEqual(record.members);
    for (const link of members) {
      expect([link.id, link.family, link.layer, link.technique]).toEqual([link.id, 'overlay', 'overlay', 'overlay']);
    }
    // The routed contrast is the only link the router was given, so the sheet still has both layers.
    const routed = model.links.filter(link => link.layer === 'routed');
    expect(routed.map(link => link.id)).toEqual(['link-5']);

    // What the reader sees: four thin translucent lines under the routed layer, not four orthogonal
    // routed ones. The SVG's overlay layer holds exactly the group-link's members.
    const svg = render(model);
    const overlay = svg.slice(svg.indexOf('class="overlay-links"'), svg.indexOf('class="links"'));
    expect([...overlay.matchAll(/<path class="link-line overlay-line/g)]).toHaveLength(4);
    const routedLayer = svg.slice(svg.indexOf('class="links"'));
    expect([...routedLayer.matchAll(/<path class="link-line /g)]).toHaveLength(1);
  }, 60000);

  it('records the membership a group-link stands for on every overlay member', async () => {
    const model = await run(doc);
    const svg = render(model);
    // The M1 fallback draws the members and keeps the count as a tooltip; that survives the layer.
    expect([...svg.matchAll(/north – south: 4 links/g)]).toHaveLength(4);
  }, 60000);

  it('lets an authored route decide the layer above aggregation, as Q30 orders them', () => {
    // `route: group-link` names an aggregation, not a layer: the class's family still decides.
    const aggregated = resolve(parse(doc.replace('  - [alpha, charlie, { class: sync }]\n'
      + '  - [alpha, delta, { class: sync }]\n  - [bravo, charlie, { class: sync }]\n'
      + '  - [bravo, delta, { class: sync }]', '  - [north, south, { class: sync, route: group-link }]')));
    expect(aggregated.groupLinks).toHaveLength(1);
    expect(aggregated.groupLinks[0]?.layer).toBe('overlay');
    expect(aggregated.links.filter(link => link.groupLink !== undefined)
      .every(link => link.layer === 'overlay' && link.technique === 'overlay')).toBe(true);

    // An authored `route:` on one member refuses the aggregation outright, so the override wins.
    const overridden = resolve(parse(doc.replace('  - [bravo, delta, { class: sync }]',
      '  - [bravo, delta, { class: sync, route: orthogonal }]')));
    expect(overridden.groupLinks).toEqual([]);
    expect(overridden.links.find(link => link.sourceIndex === 3)).toMatchObject({ family: 'overlay', layer: 'routed', technique: 'orthogonal' });
  });
});
