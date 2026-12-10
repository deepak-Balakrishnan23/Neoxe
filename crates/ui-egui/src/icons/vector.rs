//! Path geometry for the icon set, rasterised to tinted alpha masks.
//!
//! Two tables feed it, both written on the same 256×256 grid at the same 16-unit stroke weight, so
//! the two halves of the set read as one:
//!
//! * `assets/icons/phosphor/paths.txt` — the icons Phosphor has an equivalent for (MIT). Phosphor
//!   ships each as one filled outline, so a ring is an outer contour with an inner one wound the
//!   other way.
//! * `assets/icons/neoxe/paths.txt` — NeoXe's own marks for the design-tool concepts Phosphor has
//!   no equivalent for (padding, corner radius, auto layout, arcs, shape builder …). These are
//!   written as centrelines to stroke, plus a second path for the parts that are solid and a
//!   fade for the gradient kinds, which is how they pick up Phosphor's round caps and joins.
//!
//! Both are rasterised the same way, and for the same reason: egui's painter has no even-odd or
//! nonzero fill, and no round caps, so neither the holes nor the joins survive being drawn as
//! shapes. Each icon is rasterised once per pixel size into a white alpha mask, kept as a texture,
//! and tinted when drawn. A mask is coverage, so a gradient kind's fade lives in it as graded
//! alpha; nothing about it needs a second code path.

use std::collections::HashMap;
use std::sync::OnceLock;

use egui::{ColorImage, Painter, Rect, TextureHandle, TextureOptions};

use super::Icon;

/// Phosphor's grid: every path in both tables is written in this box.
const GRID: f32 = 256.0;
/// Phosphor's regular weight, and so NeoXe's: what a 1-unit stroke on the 16-unit grid comes to.
const STROKE: f32 = 16.0;
/// The largest mask we rasterise; icons are drawn at ~16 px, so this leaves room for zoom and for
/// high-density displays without letting a bad rect allocate something huge.
const MAX_PX: usize = 256;

/// What an icon is drawn from.
#[derive(Clone, Copy)]
enum Geom {
    /// A Phosphor outline, filled with the nonzero rule.
    Filled(&'static str),
    /// NeoXe's own mark: centrelines to stroke, solid parts to fill, and a fade. Any may be empty.
    Drawn { stroke: &'static str, fill: &'static str, fade: Option<Fade> },
}

/// A graded wash over part of the grid, opaque at its start and clear at its edge.
///
/// This is how the gradient-kind icons show what they are. The mask is coverage, not colour, so a
/// fade lives in it as graded alpha and the icon's own colour tints it — exactly what the painter
/// does with the fully opaque parts, with no second code path.
#[derive(Clone, Copy)]
enum Fade {
    /// Across a box, opaque at its left edge and clear at its right.
    Linear { x0: f32, y0: f32, x1: f32, y1: f32 },
    /// Out from a point, by distance: a circle for `Radial`, a square on its corner for `Diamond`.
    Round { cx: f32, cy: f32, r: f32, diamond: bool },
    /// Once round from the top, clockwise, inside a circle.
    Angular { cx: f32, cy: f32, r: f32 },
}

impl Fade {
    /// `spec` as written in the table: a kind and its numbers, in grid units.
    fn parse(spec: &str) -> Option<Self> {
        let mut w = spec.split(' ');
        let kind = w.next()?;
        let n: Vec<f32> = w.map(|v| v.parse().ok()).collect::<Option<_>>()?;
        match (kind, n.as_slice()) {
            ("linear", &[x0, y0, x1, y1]) => Some(Self::Linear { x0, y0, x1, y1 }),
            ("radial", &[cx, cy, r]) => Some(Self::Round { cx, cy, r, diamond: false }),
            ("diamond", &[cx, cy, r]) => Some(Self::Round { cx, cy, r, diamond: true }),
            ("angular", &[cx, cy, r]) => Some(Self::Angular { cx, cy, r }),
            _ => None,
        }
    }

    /// How opaque the wash is at grid point (`x`, `y`): 1 at its start, 0 at its edge and outside.
    fn at(self, x: f32, y: f32) -> f32 {
        let t = match self {
            Self::Linear { x0, y0, x1, y1 } => {
                if x < x0 || x > x1 || y < y0 || y > y1 {
                    return 0.0;
                }
                (x - x0) / (x1 - x0)
            }
            Self::Round { cx, cy, r, diamond } => {
                let (dx, dy) = ((x - cx).abs(), (y - cy).abs());
                (if diamond { dx + dy } else { dx.hypot(dy) }) / r
            }
            // The seam at the top is where the sweep starts and ends, so it reads as one turn.
            Self::Angular { cx, cy, r } => {
                if (x - cx).hypot(y - cy) > r {
                    return 0.0;
                }
                ((x - cx).atan2(cy - y).rem_euclid(std::f32::consts::TAU)) / std::f32::consts::TAU
            }
        };
        (1.0 - t).clamp(0.0, 1.0)
    }

    /// The box the wash covers, in grid units.
    fn bounds(self) -> neoxe_geom::kurbo::Rect {
        let r = |x0: f32, y0: f32, x1: f32, y1: f32| neoxe_geom::kurbo::Rect::new(x0.into(), y0.into(), x1.into(), y1.into());
        match self {
            Self::Linear { x0, y0, x1, y1 } => r(x0, y0, x1, y1),
            Self::Round { cx, cy, r: rad, .. } | Self::Angular { cx, cy, r: rad } => r(cx - rad, cy - rad, cx + rad, cy + rad),
        }
    }
}

/// An icon's geometry, and where its ink sits in the grid as fractions of it (left, top, width,
/// height).
#[derive(Clone, Copy)]
struct Entry {
    geom: Geom,
    ink: (f32, f32, f32, f32),
}

/// `Icon::name()` → its entry, built once from the two tables. Phosphor wins where both have an
/// entry, so adopting an upstream mark is a one-line edit to its table.
///
/// Measuring the ink happens here rather than per paint: `paint` needs the box for every icon on
/// screen on every frame, and parsing the path to find it again would be the same answer at
/// several microseconds a time. An entry whose paths do not parse, or that has no ink, is left
/// out; `every_icon_is_drawn_from_paths` is what catches that.
fn table() -> &'static HashMap<&'static str, Entry> {
    static T: OnceLock<HashMap<&'static str, Entry>> = OnceLock::new();
    T.get_or_init(|| {
        let mut g: HashMap<&'static str, Geom> = include_str!("../../../../assets/icons/neoxe/paths.txt")
            .lines()
            .filter_map(|l| {
                let mut c = l.split('\t');
                let (name, stroke, fill, fade) = (c.next()?, c.next()?, c.next()?, c.next()?);
                let d = |s: &'static str| if s == "-" { "" } else { s };
                Some((name, Geom::Drawn { stroke: d(stroke), fill: d(fill), fade: Fade::parse(fade) }))
            })
            .collect();
        g.extend(
            include_str!("../../../../assets/icons/phosphor/paths.txt").lines().filter_map(|l| l.split_once('\t')).map(|(n, d)| (n, Geom::Filled(d))),
        );
        g.into_iter().filter_map(|(name, geom)| Some((name, Entry { geom, ink: measure(geom)? }))).collect()
    })
}

/// Where `geom`'s ink sits in the 256 grid, as fractions of it. The mask covers only this, so a
/// mark's painted bounds are its ink and not the whole box — a dash stays a dash to anything
/// measuring it, and nothing is rasterised for the empty margin.
fn measure(geom: Geom) -> Option<(f32, f32, f32, f32)> {
    let b = match geom {
        Geom::Filled(d) => bounds(d)?,
        // A round cap or join is the centreline swept by a disc, so the ink reaches exactly half a
        // stroke beyond it on every side.
        Geom::Drawn { stroke, fill, fade } => {
            let parts = [bounds(stroke).map(|b| b.inflate(f64::from(STROKE) / 2.0, f64::from(STROKE) / 2.0)), bounds(fill), fade.map(Fade::bounds)];
            parts.into_iter().flatten().reduce(|a, b| a.union(b))?
        }
    };
    let (w, h) = (b.width() as f32, b.height() as f32);
    (w > 0.0 && h > 0.0).then(|| (b.x0 as f32 / GRID, b.y0 as f32 / GRID, w / GRID, h / GRID))
}

/// The geometry for `icon`, if either table has it.
fn geom(icon: Icon) -> Option<Geom> {
    table().get(icon.name()).map(|e| e.geom)
}

/// `d`'s bounding box in grid units, or `None` if it is empty or does not parse.
fn bounds(d: &str) -> Option<neoxe_geom::kurbo::Rect> {
    use neoxe_geom::kurbo::Shape as _;
    let b = neoxe_geom::svg_path(d).ok()?.bounding_box();
    (b.width() > 0.0 && b.height() > 0.0).then_some(b)
}

/// Where `icon`'s ink sits in its grid, as fractions of it; measured once, in [`table`].
fn ink_box(icon: Icon) -> Option<(f32, f32, f32, f32)> {
    table().get(icon.name()).map(|e| e.ink)
}

/// `d` as a tiny-skia path, flattened to lines at `tol` grid units. Flattening keeps this
/// independent of tiny-skia's curve types, and round joins at the extra vertices are exact: the
/// stroked outline is the same swept disc either way.
fn skia_path(d: &str, tol: f64) -> Option<tiny_skia::Path> {
    if d.is_empty() {
        return None;
    }
    let bez = neoxe_geom::svg_path(d).ok()?;
    let mut b = tiny_skia::PathBuilder::new();
    let mut open = false;
    neoxe_geom::kurbo::flatten(bez.iter(), tol, |el| match el {
        neoxe_geom::kurbo::PathEl::MoveTo(p) => {
            if open {
                b.close();
            }
            b.move_to(p.x as f32, p.y as f32);
            open = true;
        }
        neoxe_geom::kurbo::PathEl::LineTo(p) => b.line_to(p.x as f32, p.y as f32),
        neoxe_geom::kurbo::PathEl::ClosePath => {
            b.close();
            open = false;
        }
        _ => {}
    });
    if open {
        b.close();
    }
    b.finish()
}

/// `icon`'s ink rasterised to a white mask `w`×`h` pixels, or `None` if its paths do not parse or
/// the size is unusable.
fn mask(icon: Icon, w: usize, h: usize) -> Option<ColorImage> {
    let g = geom(icon)?;
    let (bx, by, bw, bh) = ink_box(icon)?;
    let tol = f64::from(GRID) / (w.max(h) as f64 * 4.0).max(1.0);
    let mut pix = tiny_skia::Pixmap::new(w as u32, h as u32)?;
    let mut paint = tiny_skia::Paint::default();
    paint.set_color(tiny_skia::Color::WHITE);
    paint.anti_alias = true;
    // Scale the ink box up to the mask and slide its top-left to the origin.
    let (kx, ky) = (w as f32 / (bw * GRID), h as f32 / (bh * GRID));
    let ts = tiny_skia::Transform::from_scale(kx, ky).pre_translate(-bx * GRID, -by * GRID);
    match g {
        // Nonzero, as SVG fills by default: that is what makes Phosphor's inner contours cut holes.
        Geom::Filled(d) => {
            pix.fill_path(&skia_path(d, tol)?, &paint, tiny_skia::FillRule::Winding, ts, None);
        }
        Geom::Drawn { stroke, fill, .. } => {
            // Both are white and opaque, so drawing one over the other unions them; no winding
            // has to agree between a mark's strokes and its solid parts.
            if let Some(p) = skia_path(stroke, tol) {
                let s = tiny_skia::Stroke {
                    width: STROKE,
                    line_cap: tiny_skia::LineCap::Round,
                    line_join: tiny_skia::LineJoin::Round,
                    ..Default::default()
                };
                pix.stroke_path(&p, &paint, &s, ts, None);
            }
            if let Some(p) = skia_path(fill, tol) {
                pix.fill_path(&p, &paint, tiny_skia::FillRule::Winding, ts, None);
            }
        }
    }
    // tiny-skia's pixels are premultiplied white, so the alpha channel alone is the coverage.
    // Writing it back as white at straight alpha keeps a half-covered edge half-bright once the
    // painter has tinted it, and lets a fade read as the ramp it is rather than as its square.
    let fade = match g {
        Geom::Drawn { fade, .. } => fade,
        Geom::Filled(_) => None,
    };
    let mut pixels = Vec::with_capacity(w * h);
    for (i, px) in pix.pixels().iter().enumerate() {
        let mut a = f32::from(px.alpha()) / 255.0;
        if let Some(f) = fade {
            // This pixel's centre back in grid units, undoing the transform the paths went
            // through; the wash joins the ink rather than lightening what is already drawn.
            let (gx, gy) = (bx * GRID + ((i % w) as f32 + 0.5) / kx, by * GRID + ((i / w) as f32 + 0.5) / ky);
            a = a.max(f.at(gx, gy));
        }
        pixels.push(egui::Color32::from_white_alpha((a * 255.0).round() as u8));
    }
    Some(ColorImage { size: [w, h], pixels, source_size: egui::vec2(w as f32, h as f32) })
}

/// The cached mask texture for `icon` at `w`×`h` pixels, rasterising it on first use.
fn texture(ctx: &egui::Context, icon: Icon, w: usize, h: usize) -> Option<TextureHandle> {
    type Cache = HashMap<(Icon, usize, usize), Option<TextureHandle>>;
    let key = egui::Id::unique("icon_masks");
    if let Some(hit) = ctx.data_mut(|d| d.get_temp::<std::sync::Arc<Cache>>(key).and_then(|c| c.get(&(icon, w, h)).cloned())) {
        return hit;
    }
    let made = mask(icon, w, h).map(|img| ctx.load_texture(format!("icon-{}-{w}x{h}", icon.name()), img, TextureOptions::LINEAR));
    ctx.data_mut(|d| {
        let cache = d.get_temp_mut_or_default::<std::sync::Arc<Cache>>(key);
        std::sync::Arc::make_mut(cache).insert((icon, w, h), made.clone());
    });
    made
}

/// Paint `icon` into `rect` in `color`, from the path table it is written in.
///
/// Nothing is painted if the icon has no geometry, which a test rules out for every variant: a
/// missing mark is better than a guessed one, and the test is where it should be caught.
pub fn paint(painter: &Painter, rect: Rect, icon: Icon, color: egui::Color32) {
    let Some((bx, by, bw, bh)) = ink_box(icon) else { return };
    let ppp = painter.ctx().pixels_per_point();
    // The icon's square box, snapped to whole pixels so the mask lands on the grid it was drawn
    // for; the ink then takes its own fraction of that box.
    let side = rect.width().min(rect.height());
    let snap = |v: f32| (v * ppp).round() / ppp;
    let (x0, y0) = (snap(rect.center().x - side / 2.0), snap(rect.center().y - side / 2.0));
    let (w, h) = (((bw * side * ppp).round() as usize).clamp(1, MAX_PX), ((bh * side * ppp).round() as usize).clamp(1, MAX_PX));
    let Some(tex) = texture(painter.ctx(), icon, w, h) else { return };
    let at = Rect::from_min_size(egui::pos2(snap(x0 + bx * side), snap(y0 + by * side)), egui::vec2(w as f32 / ppp, h as f32 / ppp));
    painter.image(tex.id(), at, Rect::from_min_max(egui::pos2(0.0, 0.0), egui::pos2(1.0, 1.0)), color);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_table_line_parses_and_names_a_real_icon() {
        // Read the files, not `table()`: a line that does not parse is dropped on the way in, so
        // checking the built table would be checking what survived rather than what was written.
        let known: std::collections::HashSet<&str> = Icon::ALL.iter().map(|i| i.name()).collect();
        let neoxe = include_str!("../../../../assets/icons/neoxe/paths.txt");
        let phosphor = include_str!("../../../../assets/icons/phosphor/paths.txt");
        for (file, line) in neoxe.lines().map(|l| ("neoxe", l)).chain(phosphor.lines().map(|l| ("phosphor", l))) {
            let cols: Vec<&str> = line.split('\t').collect();
            let want = if file == "neoxe" { 4 } else { 2 };
            assert_eq!(cols.len(), want, "{file}: a line needs {want} tab-separated columns, got {}: {line:.40}", cols.len());
            let name = cols[0];
            assert!(known.contains(name), "{name} is in the {file} table but is not an Icon variant");
            for d in &cols[1..if file == "neoxe" { 3 } else { 2 }] {
                assert!(*d == "-" || neoxe_geom::svg_path(d).is_ok(), "{name} has path data that does not parse");
            }
            if file == "neoxe" {
                assert!(cols[3] == "-" || Fade::parse(cols[3]).is_some(), "{name} has a fade spec that does not parse: {}", cols[3]);
            }
        }
    }

    #[test]
    fn every_icon_is_drawn_from_paths() {
        // `draw`'s catch-all arm stands in for this check: with a table entry for every icon,
        // nothing reaches it, so a new variant that is drawn neither way fails here instead of
        // painting nothing in the UI.
        for &icon in Icon::ALL {
            assert!(geom(icon).is_some(), "{} has no path in either table", icon.name());
            assert!(ink_box(icon).is_some(), "{} has no ink", icon.name());
        }
    }

    /// The gradient kinds' icons show a fade: inside the frame the mark runs from opaque to clear,
    /// which is the only thing telling one kind from another.
    #[test]
    fn gradient_icons_fade() {
        let px = 48usize;
        for icon in [Icon::GradientLinear, Icon::GradientRadial, Icon::GradientAngular, Icon::GradientDiamond] {
            let m = mask(icon, px, px).expect("a gradient rasterises");
            // The frame's ink is the outer twelfth of the box on each side, so the middle two
            // thirds is the wash alone: every alpha in it belongs to the fade.
            let band = px / 6..px * 5 / 6;
            let inner: Vec<u8> = band.clone().flat_map(|y| band.clone().map(move |x| (x, y))).map(|(x, y)| m.pixels[y * px + x].a()).collect();
            let (lo, hi) = (*inner.iter().min().unwrap(), *inner.iter().max().unwrap());
            assert!(lo < 32, "{icon:?} must fade to clear, but its faintest pixel is {lo}");
            assert!(hi > 223, "{icon:?} must reach opaque, but its strongest pixel is {hi}");
            // A ramp, not a step: the four kinds each put a different count in the middle band.
            let mid = inner.iter().filter(|&&a| (64..192).contains(&a)).count();
            assert!(mid > inner.len() / 10, "{icon:?} should grade, not switch: {mid} of {} pixels are mid-tone", inner.len());
        }
    }

    /// No two gradient kinds draw the same wash, or the picker could not be read.
    #[test]
    fn gradient_kinds_differ() {
        let kinds = [Icon::GradientLinear, Icon::GradientRadial, Icon::GradientAngular, Icon::GradientDiamond];
        let drawn: Vec<Vec<u8>> = kinds.iter().map(|&i| mask(i, 32, 32).expect("rasterises").pixels.iter().map(egui::Color32::a).collect()).collect();
        for (i, a) in drawn.iter().enumerate() {
            for b in &drawn[i + 1..] {
                assert_ne!(a, b, "two gradient kinds rasterise alike");
            }
        }
    }

    #[test]
    fn a_ring_keeps_its_hole() {
        // Ellipse maps to Phosphor's `circle`: an outer contour and an inner one. If the fill rule
        // were ignored the middle would be solid, which is the bug this whole module exists for.
        let m = mask(Icon::Ellipse, 64, 64).expect("circle rasterises");
        let alpha = |x: usize, y: usize| m.pixels[y * 64 + x].a();
        assert_eq!(alpha(32, 32), 0, "the middle of a ring must stay empty");
        // The mask is cropped to the ink, so the rim meets the centre column at the very top.
        assert!((0..4).any(|y| alpha(32, y) > 0), "the rim must be drawn");
        let ink = m.pixels.iter().filter(|p| p.a() > 0).count();
        assert!(ink > 200, "a 64 px ring should cover a good many pixels, not {ink}");
    }

    #[test]
    fn a_dash_is_wide_and_flat_not_a_full_square() {
        // Minus is a bar across the middle of its grid: the mask is cropped to that ink, so
        // anything measuring the mark sees a dash rather than the whole icon box.
        let (_, _, w, h) = ink_box(Icon::Minus).expect("minus has a box");
        assert!(w > h * 4.0, "a dash should be far wider than it is tall, got {w}×{h}");
    }

    #[test]
    fn a_drawn_mark_is_stroked_at_phosphors_weight() {
        // ArcRatio is two bare rings. Across the middle the mask must read empty, ring, empty,
        // ring, empty — five runs — and each ring must come out one 16-unit stroke wide, the same
        // weight the Phosphor half of the set carries.
        let px = 64usize;
        let m = mask(Icon::ArcRatio, px, px).expect("arc ratio rasterises");
        let row: Vec<bool> = (0..px).map(|x| m.pixels[px / 2 * px + x].a() > 128).collect();
        let runs: Vec<usize> = row.chunk_by(|a, b| a == b).map(<[bool]>::len).collect();
        assert!(row[0], "the mask is cropped to the ink, so the outer rim starts at the left edge");
        assert_eq!(runs.len(), 7, "expected four ring walls across the middle, got {runs:?}");
        // The outer ring spans 11 grid units of the 16, so the mask's 64 px cover 11 units and one
        // 1-unit stroke is 64/11 px. Anti-aliasing moves the half-alpha edge by well under a pixel.
        let want = px as f32 * (STROKE / GRID) / (11.0 / 16.0);
        for w in [runs[0], runs[2], runs[4], runs[6]] {
            assert!((w as f32 - want).abs() <= 1.5, "a ring wall should be ~{want:.1} px of stroke, got {w}");
        }
    }

    /// Slice is one knife (#739): an outlined blade and a solid handle that covers the middle of
    /// the blade's base, so the two read as one mark rather than separate pieces.
    #[test]
    fn slice_is_one_connected_knife() {
        let px = 32usize;
        let m = mask(Icon::Slice, px, px).expect("slice rasterises");
        let ink = |x: usize, y: usize| m.pixels[y * px + x].a() > 128;
        let mut seen = vec![false; px * px];
        let first = (0..px * px).find(|&i| ink(i % px, i / px)).expect("the knife has ink");
        let mut stack = vec![first];
        seen[first] = true;
        while let Some(i) = stack.pop() {
            let (x, y) = (i % px, i / px);
            for (nx, ny) in [(x.wrapping_sub(1), y), (x + 1, y), (x, y.wrapping_sub(1)), (x, y + 1)] {
                if nx < px && ny < px && ink(nx, ny) && !seen[ny * px + nx] {
                    seen[ny * px + nx] = true;
                    stack.push(ny * px + nx);
                }
            }
        }
        let (total, reached) = ((0..px * px).filter(|&i| ink(i % px, i / px)).count(), seen.iter().filter(|s| **s).count());
        assert_eq!(reached, total, "the handle must touch the blade: {} of {total} ink pixels are a separate piece", total - reached);
    }

    /// Each corner's icon shows its own corner: no two of the four draw alike.
    #[test]
    fn corner_icons_differ() {
        let drawn: Vec<Vec<u8>> = [Icon::CornerTopLeft, Icon::CornerTopRight, Icon::CornerBottomRight, Icon::CornerBottomLeft]
            .iter()
            .map(|&icon| mask(icon, 32, 32).expect("a corner rasterises").pixels.iter().map(egui::Color32::a).collect())
            .collect();
        for (i, a) in drawn.iter().enumerate() {
            for b in &drawn[i + 1..] {
                assert_ne!(a, b, "two corner icons rasterise to the same mask");
            }
        }
    }

    #[test]
    fn a_drawn_marks_ink_box_covers_its_caps() {
        // Fixed is two uprights at x=2.5 and x=13.5 on the 16 grid, 1 unit wide. Its ink must
        // start half a stroke outside each centreline, or the mask would clip the cap.
        let (bx, _, bw, _) = ink_box(Icon::Fixed).expect("fixed has a box");
        assert!((bx - 2.0 / 16.0).abs() < 1e-4, "ink should start at 2.0 of 16, got {}", bx * 16.0);
        assert!((bw - 12.0 / 16.0).abs() < 1e-4, "ink should span 12.0 of 16, got {}", bw * 16.0);
    }
}
