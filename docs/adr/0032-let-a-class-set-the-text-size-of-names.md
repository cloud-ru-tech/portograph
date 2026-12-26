# ADR-0032 Let a class set the text size of names

A large sheet on a wall panel is drawn smaller than its native size. Then the 9 px port labels and the
11 px node names are too small to read, and the author could not change that: the input held no size, and
author CSS is paint only. A size in CSS cannot work either. The size of a name decides the size of its box,
and measurement comes before placement (invariant 4 in [`CONTEXT.md`](../../CONTEXT.md)).

Invariant 11 said that nothing is styled by value in YAML. This decision makes one exception.

## Decision

A declared class can hold typed text sizes, `title: {fontSize}` for node names and `portLabel: {fontSize}`
for port labels, beside or without `line`:

```yaml
classes:
  provider: {title: {fontSize: 14}, portLabel: {fontSize: 16}}
```

- A size stays on a class. A node, port or link still carries no value of its own. One node gets an
  exception through one more class.
- For each field, the last token in the `class` text of the element that sets the field wins. The class of
  a port wins over the class of its node. The order of the `classes` map has no meaning for a size, because
  the digest and a saved layout do not keep the key order. The rule for `line` does not change.
- `textSizes` (`src/class-style.ts`) resolves the sizes one time, before measurement. The network, the
  drawing and the saved layout hold the result as the font of each caption.
- The box grows with the text, before any engine places it. It is never smaller than the box of the default
  size, so a small size does not make a sheet denser.
- The lines of a sized name stand one measured line apart, as for the default size, so they never touch in our
  drawing. draw.io paints plain text with its own smaller step, and the name stays one editable label there. The
  export makes the middle of the lines agree: one line is at most 0.5 px off, and in a name of `n` lines a line is at
  most `0.5 px + (n - 1) / 2 × (measured step - draw.io step)` off. In draw.io two lines can touch.
- Weight and padding are fixed. Group titles, descriptions and link labels keep their sizes.
- A size is a whole number of pixels from 6 to 72.
- A size that equals the default gives the drawing without the field, byte for byte.

A size on a class of a link has no effect, and a title size on a class of a group has none. The `portLabel` of a class of a
group applies to the ports that this group declares ([ADR-0033](0033-a-group-declares-ports-on-its-frame.md)). A hand layout has fixed fonts: its commands give one
warning, `size-not-applied`.

`portLabel` can also hold `turn: auto | always`, with or without a size. It resolves as a size does.

- `always` turns the label of a named port on a top or bottom side by 90 degrees. On a left or right side the label
  stays upright. `auto` is the default: the search makes drawings with both forms and compares them. One start
  gives one form to all such ports, but a drawing can hold both: the surviving routes of a previous drawing keep the
  turns that they had, and a revision can bring in a region with the other form.
- The network holds `always` as the field `turn` of the pin and omits `auto`. Only `sizeOnFace` (`src/auto/place.ts`)
  acts on it, and stage 5 refuses a port with another turn than this function gives.
- `turn` does not move a port to a side. A turned name is as deep as it is long, so a node with such a port on its
  top or bottom side becomes higher.

`title` and `portLabel` can also hold `minScreenPx`, with or without the other fields, and the sheet `viewport`. Both only give a
warning: they are not part of the topology digest, and no drawing changes.

## Considered options

- **Sizes in the author CSS.** Refused: CSS has cascades, units and themes, and a print rule could then
  change the geometry. The engine reads CSS as paint after the layout.
- **A size on each node or port.** Refused: it is the styling by value that invariant 11 prevents, and one
  change of taste touches every element.
- **The last entry in the `classes` map wins, as for `line`.** Refused for sizes: a saved layout with sorted
  keys would read another size and would not replay.
- **`never` as a third turn.** Not added: nobody asked for it, and `auto` compares the upright form already.
- **The line step of draw.io in all exports.** Refused: it is up to 2 px smaller than the measured line, and the
  descender of one line then runs into an accent of the next line.
- **One draw.io cell for each line.** Refused: the name would not be one editable
  label, and the binding contract promises that. HTML labels can hold a line height, but the export writes
  plain text.

## Consequences

- The author can make important names larger, and the engine can choose another arrangement for them. Label
  size changes the shape of the whole drawing, not only the names.
- A size is part of the topology. A changed size makes a saved layout fail on replay; the error names the
  input path that differs. It shows values only for numbers and fixed words of the schema, never author text.
- A long turned name on the bridge between shared hubs can make that special start fail a check. The sheet still
  gets a drawing from the other starts.
- 0.7.x refuses the new fields by name, so no version number of the format changes.
- The type `ClassStyle` has an optional `line` now. It needs one of `line`, `title` or `portLabel`, as the parser does.
