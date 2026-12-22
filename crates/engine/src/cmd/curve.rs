//! Curved text (`text.curve`): text on an arc made for it, as long as the text itself, so one
//! amount bends it. The text stays text. The arc is an ordinary [`TextPath`], recognised by its
//! shape, so files hold nothing new.

use neoxe_doc::{Document, Node, NodeId, NodeKind, TextAlignH, TextAutoResize, TextData, TextPath};
use neoxe_geom::kurbo::{Affine, Arc, Shape};
use neoxe_geom::{Point, Vec2, measure::polylines};
use serde_json::{Value, json};

use super::CommandSpec;
use crate::params::{req_num, req_targets};
use crate::{Result, Session, bad, spec};

/// The angle text covers at 100% (radians): its ends don't meet.
const FULL: f64 = 340.0 * std::f64::consts::PI / 180.0;
/// The arc runs on past both ends of the text, as letters past a path's end are hidden: another
/// computer's version of the font may set it wider.
const ROOM: f64 = 1.5;
/// The longest arc: a closed one would start the text elsewhere.
const LONGEST: f64 = 350.0 * std::f64::consts::PI / 180.0;

/// The size of `t` on a straight line, and how far down its first baseline is.
fn straight(t: &TextData) -> (f64, f64, f64) {
    let mut t = t.clone();
    t.path = None;
    let l = neoxe_text::layout_cached(&t, None, None);
    (l.width, l.height, l.lines.first().map_or(0.0, |line| line.baseline))
}

/// Where along its arc text `width` wide starts (as `align` anchors it) to sit in the middle.
fn start(align: TextAlignH, width: f64, length: f64) -> f64 {
    let half = if length > 0.0 { width / 2.0 / length } else { 0.0 };
    match align {
        TextAlignH::Left | TextAlignH::Justified => 0.5 - half,
        TextAlignH::Center => 0.5,
        TextAlignH::Right => 0.5 + half,
    }
}

/// How far `t` is bent, -100..100 (negative: ends up), when it sits on an arc [`bend`] made; 0 for
/// text on no path, `None` for text on another path.
pub fn amount(t: &TextData) -> Option<f64> {
    let Some(tp) = t.path.as_deref() else { return Some(0.0) };
    let line = polylines(&tp.path())?.into_iter().next()?;
    let length = line.length();
    let at = |k: f64| line.at(k).map(|(p, _)| p);
    let (a, mid, b) = (at(0.0)?, at(0.5)?, at(1.0)?);
    // The circle through both ends and the middle, for an arc standing upright.
    let (half, rise) = ((b.x - a.x) / 2.0, a.y - mid.y);
    let radius = (half * half + rise * rise) / (2.0 * rise.abs());
    let off = 0.005 * length.max(1.0);
    let center = Point::new(mid.x, mid.y + radius * rise.signum());
    let round = [0.25, 0.75].iter().all(|k| at(*k).is_some_and(|p| ((p - center).hypot() - radius).abs() < off));
    let upright = half > 0.0 && (a.y - b.y).abs() < off && (mid.x - (a.x + b.x) / 2.0).abs() < off;
    if tp.flip || line.closed || !radius.is_finite() || !round || !upright {
        return None;
    }
    let sweep = length / radius;
    let (width, ..) = straight(t);
    // Text cleared while editing: where it started tells how wide it was.
    let width = match t.align_h {
        _ if width > 0.0 => width,
        TextAlignH::Center => length / ROOM,
        TextAlignH::Left | TextAlignH::Justified => (0.5 - tp.start()) * 2.0 * length,
        TextAlignH::Right => (tp.start() - 0.5) * 2.0 * length,
    };
    let angle = width / radius;
    let made = (sweep - (angle * ROOM).min(LONGEST)).abs() < 0.02 * sweep && (tp.start() - start(t.align_h, width, length)).abs() < 0.02;
    made.then(|| (angle / FULL * 100.0).min(100.0) * rise.signum())
}

/// Bend text layer `n` by `amount` (-100..100; 0: a straight line of auto-width text), its middle
/// staying where it is.
fn bend(n: &mut Node, amount: f64) {
    let NodeKind::Text(t) = &mut n.kind else { return };
    let (width, height, baseline) = straight(t);
    let angle = amount.abs().min(100.0) / 100.0 * FULL;
    let (path, w, h) = if angle < 1e-3 || width <= 0.0 {
        if t.path.is_none() {
            return;
        }
        t.auto_resize = TextAutoResize::WidthAndHeight;
        // Whole pixels, as auto-width text is sized.
        (None, width.ceil().max(1.0), height.max(1.0))
    } else {
        let radius = width / angle;
        let up = if amount > 0.0 { -1.0 } else { 1.0 };
        // Around the circle's centre: the direction `a` along the text is from the top (bottom) of it.
        let point = |a: f64, r: f64| Point::new(r * a.sin(), up * r * a.cos());
        // The box holds the letters: from above their tops to below their feet.
        let (tops, feet) = (radius - up * baseline, (radius + up * (height - baseline)).max(0.0));
        let outline = (0..=64).map(|i| (f64::from(i) / 64.0 - 0.5) * angle).flat_map(|a| [point(a, tops.max(0.0)), point(a, feet)]);
        let bounds = outline
            .fold(None, |r: Option<neoxe_geom::Rect>, p| Some(r.map_or(neoxe_geom::Rect::from_points(p, p), |r| r.union_pt(p))))
            .unwrap_or_default();
        let sweep = (angle * ROOM).min(LONGEST);
        // kurbo's angles run clockwise from the x axis (y down): the text runs left to right.
        let from = up * std::f64::consts::FRAC_PI_2 + up * sweep / 2.0;
        let arc = Arc::new(Point::ZERO, Vec2::new(radius, radius), from, -up * sweep, 0.0);
        let mut path = TextPath::new(&(Affine::translate(-bounds.origin().to_vec2()) * arc.to_path(1e-3)));
        path.start = start(t.align_h, width, radius * sweep);
        (Some(Box::new(path)), bounds.width(), bounds.height())
    };
    t.path = path;
    n.transform *= Affine::translate(((n.width - w) / 2.0, (n.height - h) / 2.0));
    (n.width, n.height) = (w, h);
}

/// Text on an arc made for it keeps its curve when an edit since `before` changes how wide it is
/// (other characters, font, size or alignment): the arc is made again.
pub(crate) fn follow_text(doc: &mut Document, before: &Document, id: NodeId) {
    let on_path = |doc: &Document| doc.node(id).and_then(|n| n.kind.text()).filter(|t| t.path.is_some()).cloned();
    let (Some(now), Some(was)) = (on_path(doc), on_path(before)) else { return };
    let plain = |t: &TextData| {
        let mut t = t.clone();
        t.path = None;
        t.layout_key()
    };
    // No width: no text, or no font to measure it with.
    if plain(&now) == plain(&was) || straight(&now).0 <= 0.0 {
        return;
    }
    if let Some(amount) = amount(&was)
        && let Some(n) = doc.node_mut(id)
    {
        bend(n, amount);
    }
}

fn curve(s: &mut Session, p: &Value) -> Result<Value> {
    const CMD: &str = "text.curve";
    let amount = req_num(CMD, p, "amount")?;
    if !(-100.0..=100.0).contains(&amount) {
        return Err(bad(CMD, "`amount` must be between -100 and 100"));
    }
    let ids = req_targets(CMD, s, p)?;
    let doc = s.doc()?;
    let texts: Vec<NodeId> = ids.into_iter().filter(|i| doc.node(*i).and_then(|n| n.kind.text()).is_some_and(|t| straight(t).0 > 0.0)).collect();
    if texts.is_empty() {
        return Err(bad(CMD, "select a text layer with some text, in an installed font"));
    }
    let doc = s.doc_mut()?;
    for id in &texts {
        bend(doc.get_mut(*id)?, amount);
    }
    Ok(json!({"ids": texts}))
}

pub fn specs() -> Vec<CommandSpec> {
    vec![spec!(
        "text.curve",
        "Curve text",
        "{amount: -100..100 (positive: the middle up, like a rainbow; negative: the middle down; 0: straight again), ids?}  bends text layers along an arc as long as the text, which stays editable and keeps its curve as it changes → {ids}",
        true,
        curve
    )]
}
