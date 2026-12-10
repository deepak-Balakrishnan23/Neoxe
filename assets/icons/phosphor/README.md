# Phosphor icon paths

`paths.txt` holds the SVG path data for the Phosphor icons this app draws, one icon per line as
`<NeoXe Icon variant><TAB><path d>`, on Phosphor's own 256×256 grid, regular weight.

Source: [phosphor-icons/core](https://github.com/phosphor-icons/core) `assets/regular/*.svg`,
MIT (Copyright (c) 2023 Phosphor Icons); the licence is `LICENSE.txt` here. Only the `d` attribute
of each file's single `<path>` is copied; nothing else is modified.

Icons with no Phosphor equivalent (padding, corner radius, auto layout, arcs, shape builder and
the other design-tool concepts) are NeoXe's own, in `../neoxe/paths.txt`, written on this same grid
at this same weight so the set reads as one.
