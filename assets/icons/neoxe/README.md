# NeoXe icon paths

`paths.txt` holds NeoXe's own geometry for the icons Phosphor has no equivalent for — the
design-tool concepts: padding, corner radius, auto layout, layout direction, align and distribute,
resizing, arcs, shape builder, slice, text on a path, variable width, absolute position.

One icon per line, tab separated:

```
<Icon variant><TAB><centrelines to stroke><TAB><outlines to fill><TAB><fade>
```

Any of the three may be `-` for none. Both are written on Phosphor's 256×256 grid, and the centrelines
are stroked 16 units wide with round caps and joins — Phosphor's regular weight — so the two halves
of the set carry the same colour and the same ends. `crates/ui-egui/src/icons/vector.rs` rasterises
both tables the same way.

Original artwork, MIT OR Apache-2.0, the same licence as the rest of this repository. Nothing here
is traced or copied from another icon set; the marks are the ones NeoXe has drawn since it drew
them in code, restated as paths. Coordinates sit on the same hinting grid the code drawings used:
stroke centrelines on odd multiples of 8 units, fill edges on multiples of 16, so a mark still
lands on whole pixels at 16 px.

A fade is `linear <x0> <y0> <x1> <y1>` (across a box, opaque at its left edge), `radial`/`diamond`
`<cx> <cy> <r>` (out from a point, by straight-line or by diamond distance) or `angular <cx> <cy>
<r>` (once round from the top). It is what the four gradient-kind icons are made of: a mask is
coverage, so their fade lives in it as graded alpha and the icon's own colour tints it.
