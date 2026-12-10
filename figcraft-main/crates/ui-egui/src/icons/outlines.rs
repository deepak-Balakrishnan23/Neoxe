//! Painting arbitrary outlines on a square grid, for the marks that are not icons.
//!
//! The icon set itself is drawn from the path tables in [`super::vector`]. What is left here is
//! [`paint_outlines`], which the UI uses for board shapes and stamp marks: those come from the
//! document, not from a table, so they are flattened and painted as they arrive.

use super::{Color32, Mesh, Painter, Pos2, Rect, Shape, Stroke, Vec2, pos2, triangulate};

/// A grid of `s` points per unit with its origin at `o`, painting into one painter.
struct P<'a> {
    painter: &'a Painter,
    o: Pos2,
    s: f32,
    /// One physical pixel, in points.
    px: f32,
    stroke: Stroke,
    color: Color32,
}

impl P<'_> {
    fn raw(&self, x: f32, y: f32) -> Pos2 {
        pos2(self.o.x + x * self.s, self.o.y + y * self.s)
    }
    /// A path of straight segments, drawn as given.
    fn path(&self, pts: &[(f32, f32)], closed: bool) {
        let v: Vec<Pos2> = pts.iter().map(|&(x, y)| self.raw(x, y)).collect();
        if closed {
            self.painter.add(Shape::closed_line(v, self.stroke));
        } else {
            self.painter.add(Shape::line(v, self.stroke));
        }
    }
    /// A filled polygon, convex or not.
    fn fill(&self, pts: &[(f32, f32)]) {
        let v: Vec<Pos2> = pts.iter().map(|&(x, y)| self.raw(x, y)).collect();
        let n = v.len();
        let turn = |i: usize| {
            let (a, b, c) = (v[i], v[(i + 1) % n], v[(i + 2) % n]);
            (b - a).x * (c - b).y - (b - a).y * (c - b).x
        };
        let convex = n >= 3 && ((0..n).all(|i| turn(i) >= 0.0) || (0..n).all(|i| turn(i) <= 0.0));
        if convex {
            self.painter.add(Shape::convex_polygon(v, self.color, Stroke::NONE));
            return;
        }
        let indices = triangulate(&v);
        if !indices.is_empty() {
            let mut mesh = Mesh::default();
            for p in &v {
                mesh.colored_vertex(*p, self.color);
            }
            mesh.indices = indices;
            self.painter.add(Shape::mesh(mesh));
        }
        // A hairline around the mesh gives it the same soft edge as the convex fills.
        self.painter.add(Shape::closed_line(v, Stroke::new(self.px, self.color)));
    }
}

/// SVG path data outlines on a `size`-unit box, painted into `rect`: each part filled, or
/// stroked `width` box units wide. Board shapes and stamp marks are drawn this way in the UI from
/// the same outlines the canvas has.
pub fn paint_outlines(painter: &Painter, rect: Rect, size: f64, parts: &[(&neoxe_geom::BezPath, bool)], color: Color32, width: f32) {
    let s = rect.width().min(rect.height()) / size as f32;
    let px = 1.0 / painter.ctx().pixels_per_point();
    let o = rect.center() - Vec2::splat(size as f32 * s / 2.0);
    let p = P { painter, o, s, px, stroke: Stroke::new((width * s).max(px), color), color };
    for (path, filled) in parts {
        let mut sub: Vec<(f32, f32)> = Vec::new();
        let flush = |sub: &mut Vec<(f32, f32)>, closed: bool| {
            if sub.len() >= 2 {
                if *filled { p.fill(sub) } else { p.path(sub, closed) }
            }
            sub.clear();
        };
        let mut closed = false;
        neoxe_geom::kurbo::flatten(path.iter(), 0.25, |el| match el {
            neoxe_geom::kurbo::PathEl::MoveTo(q) => {
                flush(&mut sub, closed);
                closed = false;
                sub.push((q.x as f32, q.y as f32));
            }
            neoxe_geom::kurbo::PathEl::LineTo(q) => sub.push((q.x as f32, q.y as f32)),
            neoxe_geom::kurbo::PathEl::ClosePath => closed = true,
            _ => {}
        });
        flush(&mut sub, closed);
    }
}
