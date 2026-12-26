# Native SVG binding contract

Schema version: **1**.

This document is the interface between the portograph SVG export and the tools that read it, for
example an interactive viewer that highlights a link and its two ports. A reader can depend on each
rule in this document. A change to a rule increments the schema version.

The contract applies to the SVG of the automatic layout engine: `portograph render` with no hand
layout, `render(model)` and `renderAutoSvg(drawing)`. The replay of a saved layout
(`portograph render saved.layout.json`, or `--layout saved.layout.json` with the YAML) is in the
contract also: the same writer draws it. The [hand layout](hand-layout.md) writer uses the schema 1 attributes for groups, nodes, ports, ordinary links and their labels on sheets with group ports. A bare end has an empty port element, and a bare group end has no dot. Hand buses and metadata selection are outside this SVG contract. Hand sheets without group ports keep their earlier markup. For the draw.io export, see the
[draw.io binding contract](drawio-binding-contract.md).

## 1. File format

- The export is one `<svg>` element in the SVG namespace. The root carries `data-pg-schema="1"`.
- Each bound element carries `data-pg-kind`. This attribute and the attributes of section 3 are the
  contract. A reader selects by attribute, with an XML parser or with CSS attribute selectors.
- An element with no `data-pg-kind` is not bound. A row of the legend has a `data-id` and a
  `data-kind` of its own; it has no `data-pg-kind`, and a reader must ignore it.
- The root `<svg>` carries the document background as `style="background:…"`. No element is drawn
  only to be a background. For the `auto` theme, the `<style>` element changes the background for a
  dark colour scheme and for print. A viewer that does not read a root CSS background (for
  example resvg) shows the background as transparent. The background is paint
  (section 6).

```xml
<svg xmlns="http://www.w3.org/2000/svg" data-pg-schema="1" …>
  <g data-pg-kind="node" data-id="A">…</g>
  <polyline data-pg-kind="link" data-id="wire-9" data-from="A.p1" data-to="B.p1" …/>
  <g data-pg-kind="port" data-id="A.p1" data-owner="A" data-side="E" data-kind="named" data-active="true">…</g>
</svg>
```

## 2. Kinds and selectors

| Thing | Selector | `data-id` |
| --- | --- | --- |
| node | `[data-pg-kind="node"]` | the YAML node ID |
| group | `[data-pg-kind="group"]` | the YAML group ID |
| duo | `[data-pg-kind="duo"]` | the YAML duo ID. Only a duo whose two nodes have the same parent has a frame and an element |
| port | `[data-pg-kind="port"]` | section 2.2. `data-kind` gives the type of port |
| link | `[data-pg-kind="link"]` | section 2.1. One element for one link |
| link label | `[data-pg-kind="link-label"]` | none. `data-cable` is the `data-id` of the link |
| group title | `[data-pg-kind="group-title"]` or `[data-pg-kind="duo-title"]` | none. `data-of` is the `data-id` of the group or duo. Only a title that a link passes behind is a separate element; it paints after the links |
| bus | `[data-pg-kind="bus"]` | generated (section 2.3). One element for a mesh of several links |
| bus tap | `[data-pg-kind="bus-tap"]` | generated. The line from one member node to the bus. It is not a link |

`data-id` is unique among the elements of one kind. Two elements of different kinds can have the
same `data-id`, so always select by the kind and the ID together:
`[data-pg-kind="link"][data-id="wire-9"]`.

### 2.1 Link IDs

1. A link with `id:` in the YAML has that ID.
2. Any other link has the generated ID `<from>~<to>`, in YAML direction. An end is `<owner>.<port>`
   for a named port (`<owner>.<port>#<n>` for the n-th port of one name, n > 1), `<node>` for an
   unnamed port and `<group>` for an unnamed group endpoint.
3. The second and each subsequent link with the same generated ID get `@2`, `@3`, and so on, in
   YAML order.

An ID from rule 1 does not change when you reorder the declarations, or when you add or remove a
different link. It identifies the same link with the same two ends. An ID from rule 2 does not
change when you reorder the links, but it changes when an end changes. The `@<k>` of rule 3 follows
YAML order: when you reorder or remove a parallel link, the other parallel links can exchange or
change their IDs. Give a link an `id:` when a reader must find it through such changes.

### 2.2 Port IDs

`data-kind` on a port gives its type:

| `data-kind` | Port | `data-id` |
| --- | --- | --- |
| `named` | a port declared by a node or group | `<owner>.<port>`, or `<owner>.<port>#<n>` for the n-th port of one name, n > 1. The owner is the node or group ID |
| `anonymous` | an unnamed port: the own point of a link end that names only a node. The two ends of a bus tap that are not named ports are also `anonymous`: the point on the member node, and the joint on the bus | generated. It can change when the links change |
| `frame` | an unnamed group endpoint: an unnamed link end on the frame of a group | generated. It can change when the links change |

Do not parse the ID of a port to find its owner. Read `data-owner` (section 4.1).

### 2.3 Supplied IDs and generated IDs

An ID that the caller supplies in the YAML (a node, a group, a duo, a port name, a link `id:`)
starts with an ASCII letter or digit and contains only ASCII letters, digits, underscores and
hyphens (`^[A-Za-z0-9][A-Za-z0-9_-]*$`). The export never changes it. Thus the characters of a `data-id` tell its origin:

| `data-id` | Origin |
| --- | --- |
| ASCII letters, digits, `_` and `-` only | supplied by the caller, as written |
| contains `.` and no `:` or `~` | a named port: supplied names, joined by the export (section 2.2) |
| contains `~` | a generated link ID (section 2.1, rules 2 and 3) |
| contains `:` | generated by the export: an unnamed port, an unnamed group endpoint, a bus, a bus tap or the end of a bus tap |

Test for `:` first, then for `~`, then for `.`. A reader must not read more from a generated ID
that contains `:` than its origin. Its format is not part of the contract.

This rule is for a topology that the parser accepted. A library caller that builds a document
without the parser must use the same ID form.

## 3. Attributes

All attribute values are strings.

| Attribute | On | Value |
| --- | --- | --- |
| `data-pg-schema` | the root `<svg>` | `1` |
| `data-pg-kind` | each bound element | `node`, `group`, `duo`, `port`, `link`, `link-label`, `group-title`, `duo-title`, `bus` or `bus-tap` |
| `data-id` | node, group, duo, port, link, bus, bus tap | the ID from section 2 |
| `data-parent` | node, group, duo, bus, only when it has a parent | the `data-id` of the parent group. For a node inside a duo frame the value is `:duo:<duo ID>` (section 4.5) |
| `data-owner` | port | the `data-id` of the node, the group or the bus that holds the port |
| `data-kind` | port | `named`, `anonymous` or `frame` (section 2.2) |
| `data-side` | port | the face of the owner that holds the port: `N`, `E`, `S` or `W`. `N` is the top of the sheet |
| `data-active` | port | `true` when one or more links end on the port, else `false` |
| `data-from` | link, bus tap | link: the `data-id` of the port at the `from` end, in YAML direction. Bus tap: the `data-id` of the port on the member node |
| `data-to` | link, bus tap | link: the `data-id` of the port at the `to` end. Bus tap: the `data-id` of the joint on the bus |
| `data-cable` | link label | the `data-id` of the link that the label belongs to |
| `data-of` | group title, duo title | the `data-id` of the group or duo that the title belongs to |
| `data-members` | bus | the links that the bus stands for, as JSON (section 4.3) |
| `data-class` | node, group, port, link, bus, bus tap, only when the YAML gives a `class:` | the `class:` text of the author, as written. A character that XML 1.0 cannot carry (a control character other than a tab, a newline and a carriage return) becomes U+FFFD. For a bus and its taps it is the class of the mesh |
| `data-role` | node, group, only when the YAML gives a `role:` | the role |
| `data-icon` | node, only when the YAML gives an `icon:` | the icon name |
| `data-meta-<key>` | the root, node, group, duo, port, link, only when the caller selects the key | the value of the `meta:` key (section 5). Off by default |
| `data-member-meta` | bus, only when the caller selects a key that a member link has | the selected metadata of the member links, as JSON (section 5.1) |

## 4. How to read the file

### 4.1 The owner of a port

Read `data-owner` on the port element. For a `named` port, resolve that ID to the element with
that `data-id` and `data-pg-kind="node"` or `data-pg-kind="group"`. Readers that assume every
`named` port belongs to a node must add support for group owners in schema 1. A `frame` port
belongs to a group. An `anonymous` port belongs to a node, or to a bus for the joint of a bus tap.

The hand writer nests a node port inside its node. A group port stands outside the group element, and the automatic writer keeps all ports separate from their owners. Use `data-owner` for both writers.

### 4.2 The two ends of a link

`data-from` and `data-to` name port elements. To find the owner at an end, find the element
`[data-pg-kind="port"]` with that `data-id` and read its `data-owner`. Each end of each link and of
each bus tap has a port element.

The direction of a link is the YAML direction. A bus tap has no YAML direction: `data-from` is
always the end on the member node and `data-to` is always the joint on the bus.

In v3, an end that omits the ordinal of a repeated port name selects its first declaration.
Reordering the links keeps that selection.

Two parallel links between the same two named ports have the same `data-from` and `data-to`; only
`data-id` tells them apart. An unnamed port and an unnamed group endpoint belong to one link end only. Thus
two parallel links that end on them have different `data-from` and `data-to`, and only the owners
of those ports are the same.

### 4.3 The links of a bus

A mesh (the term of `GLOSSARY.md`) is a complete set of overlay links of one class on three
or more nodes. The export draws a mesh as one bus: one `bus` element, and one `bus-tap` element (a
tap) from each member node. A member link has no `link`
element.

`data-members` on the bus is a JSON array with one entry for each member link:
`[<link ID>, <from>, <to>]`. The link ID follows section 2.1. `<from>` and `<to>` are the ends in
YAML direction, in the form of section 2.1, rule 2. The array order is not part of the contract.

```xml
<g data-pg-kind="bus" data-id=":mesh:0" data-class="sync"
   data-members="[[&quot;s-12&quot;,&quot;n1.sync&quot;,&quot;n2&quot;],[&quot;n1.sync~n3&quot;,&quot;n1.sync&quot;,&quot;n3&quot;],[&quot;n2~n3&quot;,&quot;n2&quot;,&quot;n3&quot;]]">…</g>
```

To find a link by its ID:

1. Look for `[data-pg-kind="link"]` with that `data-id`.
2. If there is none, parse `data-members` of each bus and look for the ID there. The bus element
   and its taps are then the drawing of that link. A tap belongs to the bus that owns the port at
   one of its ends (section 4.1), and to the node that owns the other.

The `data-id` of a bus and of its taps is generated. It can change when the links change.

### 4.4 The label of a link

A link label that the layout gave a place is an element with `data-pg-kind="link-label"` and
`data-cable` equal to the `data-id` of its link. A link with no label, or with a label that has no
place, has no such element.

### 4.5 Parents and duos

`data-parent` on a node, a group or a bus is the `data-id` of the group that contains it. An
element with no `data-parent` stands at the root. The element tree does not show the nesting: the
elements of the nodes and groups are siblings.

A duo with a frame has an element with `data-pg-kind="duo"`, and `data-parent` when the pair is
inside a group. Each of its two nodes has `data-parent=":duo:<duo ID>"`. To find the frame, remove
the prefix `:duo:` and select `[data-pg-kind="duo"]` with that `data-id`.

## 5. Author metadata

The export writes no `meta:` by default. An SVG file is often shared, and a `meta:` map can hold
private fields. The caller selects the keys that the export writes:

| Interface | Selection |
| --- | --- |
| CLI | `portograph render map.yaml --meta zone,category -o map.svg` |
| Library, browser bundle | `render(model, { meta: ['zone', 'category'] })` |
| Library, one drawing | `renderAutoSvg(drawing, theme, { meta: ['zone'] }, document)` |

The selection is an array of strings. The library refuses any other value with an error. For
example, it refuses the string `'zone'`: its characters must not select the keys `z`, `o`, `n` and
`e`.

One list applies to all kinds of object. A selected key of the `meta:` map of an object becomes the
attribute `data-meta-<key>` on the element of that object:

| `meta:` on | Element |
| --- | --- |
| the document root | the root `<svg>` |
| a node, a group | the `node` or `group` element |
| a duo | the `duo` element. A duo with no frame has no element (section 5.2) |
| a port (map form) | the `port` element with `data-kind="named"` |
| a link | the `link` element. A member link of a bus: section 5.1 |

```yaml
portograph: 3
nodes:
  A: {ports: [p1], meta: {zone: "blue & green"}}
  B: [p1]
links:
  - [A.p1, B.p1, {id: wire-7, meta: {category: sample}}]
```

With `--meta zone`:

```xml
<g data-pg-kind="node" data-id="A" data-meta-zone="blue &amp; green">…</g>
<polyline data-pg-kind="link" data-id="wire-7" data-from="A.p1" data-to="B.p1" …/>
```

Rules:

- **Off by default.** With no key selected, the file has no `data-meta-` attribute and no
  `data-member-meta`, and it is byte for byte the file of an export without the option.
- **Only the selected keys.** A key that is not in the list is absent from the file. An object that
  does not have a selected key gets no attribute for it. No element inherits a value: the root
  `meta:` is on the root only.
- **The key is the attribute name.** The export adds the prefix `data-meta-` and does not change
  the key. Keys are case-sensitive in XML: `Zone` and `zone` are two attributes. An HTML parser
  changes attribute names to lower case, so use lower-case keys for an SVG that you put inline in
  an HTML page.
- **Values are XML data.** A value is a string, a finite number or a boolean, and the export writes
  it as a string. The export escapes `&`, `<`, `>`, `"` and `'`. It writes a tab, a newline, a
  carriage return, U+0085, U+2028 and U+2029 as character references, because a parser can change
  a literal one to a space. An XML parser gives back the string value: `blue & green`.
- **A character that XML cannot carry becomes U+FFFD.** XML 1.0 has no form for a control
  character other than a tab, a newline and a carriage return (U+0000 to U+001F), for half of a
  surrogate pair, or for U+FFFE and U+FFFF. The export writes U+FFFD for each such character. The same rule applies in
  `data-member-meta` (section 5.1), so one value reads the same in both places.
- **A number or a boolean is the parsed YAML scalar, as a string.** The export does not keep the
  YAML text. `1e9` gives `1000000000`, `012` gives `12`, `0x1F` gives `31`, `1.50` gives `1.5`, and
  a 30-digit integer gives `1.2345678901234568e+29`. Write a value that must be exact as a quoted
  string: `"012"` gives `012`.
- **No collision with an identity attribute.** No attribute of section 3 starts with `data-meta-`,
  and the export uses that prefix for nothing else. Thus a key cannot replace or change `data-id`,
  `data-pg-kind` or any other identity attribute. A meta key such as `owner` or `data-id` becomes
  `data-meta-owner` or `data-meta-data-id`.
- **A key that cannot be an attribute name is refused.** The selection accepts the keys that the
  input format accepts in a `meta:` map: a key starts with a letter or an underscore and contains
  only letters, digits, underscores and hyphens (ASCII), and it is not a reserved key (`id`,
  `label`, `placeholders`, a key that starts with `pg-` or `xml`, in any case). Each such key makes
  a valid XML attribute name. For any other key in the selection (a space, a colon, a quote, an
  empty string) the export writes no file: the library throws an error that names the key, and the
  CLI ends with exit status 2. Such a key cannot be in a topology, because the parser refuses it
  there also. The key `__proto__` is valid: the export writes it as `data-meta-__proto__`, like any
  other key.
- **A selected key that no object has gives a warning.** The file is written with no attribute for
  that key. The CLI gives the warning `SVG_META_KEY_UNUSED` with the key, and
  `autoSvgDiagnostics(model.drawing, keys, model.document)` returns it in the library. A key is
  case-sensitive, so `ZONE` does not select `zone`. The warning names the selected key only: no
  value, and no key that is not selected.
- **The selection has no order and no duplicates.** The export writes the metadata attributes of
  an element in sorted key order.
- **The drawing does not change.** The option adds attributes only. The geometry, the routes, the
  IDs and all other attributes are the same with and without it. The saved layout is the same.
- **The topology is necessary.** `render(model, …)` and the CLI have it. `renderAutoSvg` uses its
  fourth argument, else the topology that `autoLayout` or `restoreAutoLayout` recorded for the
  drawing. With keys selected and no topology (a drawing copied from JSON, no fourth argument), it
  throws an error. It does not write a file without the metadata.
- **Other formats.** A PNG holds no attributes, and the draw.io export always writes all `meta:`
  ([draw.io binding contract](drawio-binding-contract.md), section 4). Thus these exports cannot
  obey a selection, and they refuse one that is not empty: the CLI refuses `--meta` for PNG and
  draw.io output, and `renderAutoPng`, `renderAutoDrawio` and `drawio(model, …)` throw an error.
- **Alternatives.** With `--alternatives DIR`, each alternative SVG carries the same selected keys
  as the main SVG.

### 5.1 A bus

A member link of a bus has no `link` element (section 4.3). The bus element carries the selected
metadata of its member links in `data-member-meta`: a JSON object with one key for each member link
that has one or more selected keys. The key is the link ID, and the value is an object of the
selected keys with their values as strings. A value is the same string that `data-meta-<key>` has
on a `link` element, with U+FFFD for a character that XML cannot carry. A key that is not selected
is not in the object.

```xml
<g data-pg-kind="bus" data-id=":mesh:0" data-members="…"
   data-member-meta="{&quot;s-12&quot;:{&quot;category&quot;:&quot;clock&quot;}}">…</g>
```

A bus with no such member link has no `data-member-meta`. `data-members` is the same with and
without the option. A bus and a bus tap are not objects of the YAML: they have no `data-meta-`
attributes.

To read the metadata of a link, find the link (section 4.3). On a `link` element, read
`data-meta-<key>`. For a member of a bus, read `data-member-meta` of that bus.

### 5.2 An object with more than one element, or with none

- A link with a label has two elements. Only the `link` element carries the metadata. From a
  `link-label` element, follow `data-cable` to the link.
- A node or group is one element. Each of its named ports is a separate element and carries its own
  selected `meta:`. Read the owner's element for its metadata.
- An unnamed port and an unnamed group endpoint have no `meta:` in the YAML and get no metadata attribute.
- A duo whose two nodes have different parents has no frame and no element, so the export cannot
  write its `meta:`. When such a duo has a selected key, the CLI gives the warning
  `SVG_DUO_META_DROPPED` with the duo IDs. In the library, call
  `autoSvgDiagnostics(model.drawing, keys, model.document)`.

With a normalized `InputDocument`, the automatic exporter measures group ports again and checks
the content, ends, frame directions and measured line flags of their links. With a binding-only
`BindingDocument`, it checks identities and any labels or classes that the document states. Both forms allow updates to
metadata and CSS. A mismatch concerning a group port raises `GROUP_PORT_DRAWING_MISMATCH`.

`autoSvgDiagnostics` returns an empty list when no metadata keys are selected. This diagnostics
call skips the mismatch check in that case. The SVG export checks the drawing with or without a
metadata selection.

## 6. Not in the contract

A reader must not depend on these things. They can change in any release, with no change of the
schema version:

- the element type of a bound element (`g`, `polyline`, `path`, `rect`, `circle`, `text`), and the
  number and types of its children,
- the `class` attribute. The `pg-*` class tokens are for the style sheet of the export,
- the paint: `fill`, `stroke`, `opacity`, dash lists, fonts, the `<style>` elements, the theme and
  the document background,
- the paint order: the document order of the elements, and the containers that hold them,
- the geometry attributes (`x`, `y`, `points`, `d`, `transform`) and the `viewBox`,
- text content, and `<title>` children,
- the legend and the sheet title,
- the format of a generated ID that contains `:` (section 2.3).

## 7. Versioning

- `data-pg-schema` on the root gives the version.
- A new attribute or a new `data-pg-kind` value does not change the version. A reader must ignore
  an attribute or a kind that it does not know.
- A change to an ID format of section 2, or to the meaning of an attribute, increments the version.
- Named ports on groups use the same schema 1 identity format as named ports on nodes.

### 7.1 A file from 0.6.0

Portograph 0.6.0 writes the same `data-id`, `data-parent`, `data-owner`, `data-kind`, `data-side`,
`data-active`, `data-from`, `data-to`, `data-cable`, `data-members`, `data-class`, `data-role` and
`data-icon`, with the same values. It does not write `data-pg-schema` and `data-pg-kind`, and it
writes no `data-parent` on a bus. A reader
that must also read such a file can find the kind as follows, when the root has no
`data-pg-schema`:

| Kind | In a 0.6.0 file |
| --- | --- |
| port | an element with `data-owner` |
| link | an element with `data-from`, with no `:` in its `data-id` |
| bus tap | an element with `data-from`, with `:` in its `data-id` |
| link label | an element with `data-cable` |
| bus | an element with `data-members` |
| node, group, duo | the class token `pg-node`, `pg-group` or `pg-duo` |

## 8. Compatibility test

A reader can verify its own code with this sheet: two parallel links with authored IDs between the
same two named ports, and one isolated node.

```yaml
portograph: 3
nodes:
  A: [p1]
  B: [p1]
  C: []
links:
  - [A.p1, B.p1, {id: wire-7}]
  - [A.p1, B.p1, {id: wire-9}]
```

Render the sheet three times: as written, with the two links in reverse order, and with `wire-7`
removed. In each file, a reader that uses only the attributes of this document finds the link
`wire-9` from port `A.p1` (owner `A`) to port `B.p1` (owner `B`), and the node `C` with no port.

In the repository, `test/auto-svg-contract.test.ts` does these steps through an XML parser. Its
fixture `test/fixtures/svg-contract/an-authored-link-id-keeps-its-ends.yaml` is this sheet. The
package does not contain the test and the fixture.

`test/auto-svg-meta.test.ts` does the same for section 5, with the fixture
`test/fixtures/svg-contract/selected-meta-travels-with-its-object.yaml`.
