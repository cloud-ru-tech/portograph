# Text measurement

Core measurements use checked-in numeric glyph advances from Verdana regular and bold, at weights
400 and 700. The table covers printable ASCII, Latin-1 and the Cyrillic block. It contains no font
outlines. Run `uv run scripts/font-metrics.py` on macOS to regenerate it from the installed fonts.

Render with `Verdana, DejaVu Sans, sans-serif`, `font-kerning: none`, and `font-variant-ligatures: none`.
Measurement always uses the checked-in Verdana tables. The emitted fallbacks prevent a default serif
face when Verdana is absent. Fallback metrics can differ; install Verdana for the measured text fit.
The core does not inspect installed fonts.
Unknown code points reserve one em each and are returned in `unsupportedCharacters` for a caller diagnostic. This is a sizing fallback, not
full Unicode shaping. Tabs expand to four spaces. CRLF, CR and LF separate lines. The returned
canonical lines are also the renderer's input.

Default text is 12 px. Line height is the ceiling of the font's ascent, descent and line gap,
scaled to that size. Multiline width is the widest line; an empty string has no lines and zero
height. Measured sizes round outward. The engine's caption, port and title boxes add their own
padding to these sizes (`src/auto/network.ts`).

Node names wrap during measurement (`src/text/node-label.ts`). The default line width is
28 zero advances, about six minimum node heights at 11 px bold. Each authored line fills
greedily, then a backward pass moves words onto the following line while that reduces the
larger width of the pair. The drawing stores the resulting text on the title. Replay checks
the text against the source and measures the saved lines without choosing new breaks.
Hand layout carries the measured label into node geometry. A supplied measurement callback
sets both the width of a zero and the width of each proposed line, including any rounding
or kerning. The default uses unrounded Verdana advances and rounds the final box outward. See [node drawing style](../schema-input.md#node-drawing-style).

A class can set the size of node names and port labels (`textSizes`, `src/class-style.ts`; [ADR-0032](../adr/0032-let-a-class-set-the-text-size-of-names.md)).
The weight stays. A node name takes the larger width of its own measurement and the 12 px bold reserve.
The wrap width is in zeros of the size of the name, so the line breaks do not depend on the size.
A name below 11 px keeps the height of the 11 px name, so its node is never smaller than with the default size.

The lines of each name, of any size, stand one measured line apart. The ink of every glyph in the table is inside
the ascent and the descent, so two lines do not touch in the SVG and the PNG. The check refuses a smaller step.
draw.io paints plain text with its own step, `round(1.2 × size)`, and has no style for another one. That step is up to
2 px smaller. For a node name, and for a port name with an authored size, the draw.io export puts the middle of the lines
at the middle of the SVG lines (`src/render/port-text.ts`). One line is then at most 0.5 px off. In a name of `n` lines, a line is at most
`0.5 px + (n − 1) / 2 × (measured step − draw.io step)` off, and in draw.io two lines can touch, for example `g` above `Ù`.

Automatic port labels use 9 px regular Verdana by default. A one-line pill is 11 px high, with 3 px
padding on each end and a preferred minimum width of 24 px. The router still reserves the
10 px bold measurement. It is larger for every glyph but `:` and `;`, which are 0.06 px wider at 9 px
regular: a very long row of them (160 colons) is wider than its box, as in 0.7.3.
Short names use the available width when it is below 24 px.
A label of another size reserves its own text with the same clearance as the 10 px bold measurement (the
advance and 9 px, the lines and 3 px), or the default reservation when that is larger.
A quarter turn swaps the dimensions. A shared port keeps its full face to cover the cable
fan. SVG and draw.io use the same measured baseline and visible pill bounds.
Replaying earlier 10 px bold labels preserves their measured boxes.

A label with a box of its own size is *compact*. A shared port keeps its whole reservation.
`src/auto/port-label.ts` is the one owner of this statement: the painted box, the baselines, the paint of idle ports and the print rules ask it. The saved
layout stores it on the port as `labelStyle: compact`. The field is absent at the present default. Absent
means: a 9 px regular label is compact, and any other label fills its reservation (the 10 px bold label of
old layouts). A layout replays with the 10 px bold measurement only when each named port has that old style.
The descriptions and link labels are also 9 px regular, but they are not port labels: they have their own
font (`NOTE_FONT`, `src/auto/network.ts`).

The whole-drawing check measures each node name and port name again and refuses one that does not fit its
painted box ([objective checks](quality.md#objective-checks)). A port label of the default style is exempt,
because its reservation comes from the 10 px bold size (`portNameFits`, `src/auto/name-box.ts`). Hand-authored layouts
keep their original 10 px regular measurements for draw.io edit import.

`uv run scripts/font-reference.py` measures SVG `getBBox()` in a fresh temporary Chrome profile.
It writes [the browser reference](../../test/fixtures/text/chrome-reference.json): both weights for
`100G`, proportional Latin text, an unkerned pair, and a Cyrillic label. No current test reads it;
compare the table with it by hand after you regenerate the table. It holds `100G` at 8 px. Its Chrome width is 21.46875 px at weight 400 and 23.5625 px at weight 700.

The browser probe and font extractor run outside `src`. The library has no browser or font-file
runtime dependency, so Node and the browser bundle measure the same sizes (CONTEXT invariant 1).
