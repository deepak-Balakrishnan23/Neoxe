//! Edits over every layer of a selection, page or file at once: replacing fonts
//! (`text.replaceFonts`) and changing one value to another (`edit.bulkChange`).

use std::collections::{BTreeMap, BTreeSet};

use neoxe_color::{Color, Paint, PaintKind};
use neoxe_doc::{Document, LayoutMode, LineHeight, MainAlign, Node, NodeId, NodeKind, StyleId, StyleKind, TextStyle, VariableValue};
use serde_json::{Value, json};

use super::CommandSpec;
use super::lists::{BoundList, list_binding, stop_binding};
use super::props::{line_height, set_family};
use super::styles::{bound_before, detach_edited};
use crate::design::scope_of;
use crate::params::{boolean, color, get, num, req_string};
use crate::selection_colors::{collect, put_paint};
use crate::{Result, Session, bad, components, library, spec, style_vars};

/// Every layer under `roots`, without the pages themselves.
pub fn layers_under(doc: &Document, roots: &[NodeId]) -> Vec<NodeId> {
    roots.iter().flat_map(|r| doc.subtree(*r)).filter(|i| doc.node(*i).is_some_and(|n| !n.is_page())).collect()
}

/// Run `edit` on the layers under `roots`: first those outside instances, whose copies follow, then
/// instances inside main components, then the other instances. So a copy only gets an override for
/// what its main component didn't change.
fn mains_first(doc: &mut Document, roots: &[NodeId], mut edit: impl FnMut(&mut Document, &[NodeId]) -> Result<()>) -> Result<()> {
    let stage_of = |doc: &Document, id: NodeId| match (components::owning_instance(doc, id), components::owning_component(doc, id)) {
        (None, _) => 0,
        (Some(_), Some(_)) => 1,
        (Some(_), None) => 2,
    };
    for stage in 0..3 {
        let ids: Vec<NodeId> = layers_under(doc, roots).into_iter().filter(|i| stage_of(doc, *i) == stage).collect();
        if ids.is_empty() {
            continue;
        }
        let before = doc.clone();
        let bound = bound_before(doc, &ids);
        edit(doc, &ids)?;
        detach_edited(doc, &bound);
        crate::normalize(doc, &before);
    }
    Ok(())
}

/// Put `doc` in the session, if it differs: a run that changes nothing makes no undo step.
fn commit(s: &mut Session, doc: Document) -> Result<()> {
    if s.doc()? != &doc {
        *s.doc_mut()? = doc;
    }
    Ok(())
}

/// Lower-case family → the family that replaces it and its styles.
type Fonts = BTreeMap<String, (String, Vec<String>)>;

fn fonts_of(cmd: &str, p: &Value) -> Result<Fonts> {
    let Some(Value::Object(map)) = get(p, "fonts") else { return Err(bad(cmd, "`fonts` must be an object: {\"Old family\": \"New family\"}")) };
    let mut fonts = Fonts::new();
    for (from, to) in map {
        let to = to.as_str().map(str::trim).filter(|t| !t.is_empty()).ok_or_else(|| bad(cmd, format!("`fonts`: \"{from}\" needs a family name")))?;
        if from.trim() != to {
            fonts.insert(from.trim().to_lowercase(), (to.to_string(), neoxe_text::family_styles(to)));
        }
    }
    Ok(fonts)
}

fn swapped<'a>(fonts: &'a Fonts, family: &str) -> Option<&'a (String, Vec<String>)> {
    fonts.get(&family.trim().to_lowercase())
}

fn swap(fonts: &Fonts, style: &mut TextStyle) {
    if let Some((family, styles)) = swapped(fonts, &style.font_family) {
        set_family(style, family, styles);
    }
}

fn replace_fonts(s: &mut Session, p: &Value) -> Result<Value> {
    const CMD: &str = "text.replaceFonts";
    let fonts = fonts_of(CMD, p)?;
    let (scope, roots, ..) = scope_of(s, CMD, p)?;
    let mut doc = s.doc()?.clone();
    let uses = |doc: &Document, id: NodeId| match doc.node(id).map(|n| &n.kind) {
        Some(NodeKind::Text(t)) => {
            std::iter::once(&t.style).chain(t.runs.iter().map(|r| &r.style)).any(|st| swapped(&fonts, &st.font_family).is_some())
        }
        _ => false,
    };
    let layers = layers_under(&doc, &roots).into_iter().filter(|i| uses(&doc, *i)).count();
    let (mut styles, mut variables) = (0, 0);
    if scope == "document" {
        // What layers share changes first: the layers using it follow and stay linked.
        let before = doc.clone();
        for id in crate::fonts::family_variables(&doc).into_iter().filter(|id| !library::is_remote_variable(&before, id)) {
            let Some(var) = doc.variables.variables.iter_mut().find(|v| v.id == id) else { continue };
            let mut hit = false;
            for value in var.values.values_mut() {
                if let VariableValue::String(name) = value
                    && let Some((family, _)) = swapped(&fonts, name)
                {
                    *name = family.clone();
                    hit = true;
                }
            }
            variables += usize::from(hit);
        }
        for st in doc.styles.iter_mut().filter(|st| !library::is_remote_style(&before, &st.id) && !st.bound.contains_key("fontFamily")) {
            if let StyleKind::Text { style, .. } = &mut st.kind
                && swapped(&fonts, &style.font_family).is_some()
            {
                swap(&fonts, style);
                styles += 1;
            }
        }
        crate::normalize(&mut doc, &before);
    }
    mains_first(&mut doc, &roots, |doc, ids| {
        for id in ids.iter().filter(|i| uses(doc, **i)).copied().collect::<Vec<_>>() {
            if let NodeKind::Text(t) = &mut doc.get_mut(id)?.kind {
                let len = t.char_count();
                t.restyle(0, len, |st| swap(&fonts, st));
            }
        }
        Ok(())
    })?;
    commit(s, doc)?;
    let warnings: Vec<String> = fonts.values().filter_map(|(family, _)| crate::fonts::missing_warning(family)).collect();
    Ok(json!({"layers": layers, "styles": styles, "variables": variables, "warnings": warnings}))
}

/// What `edit.bulkChange` changes: a value and the one that takes its place.
#[derive(Clone, Copy, Debug)]
enum Change {
    FontSize(f64, f64),
    LineHeight(LineHeight, LineHeight),
    CornerRadius(f64, f64),
    Spacing(f64, f64),
    Opacity(f64, f64),
    Color(Color, Color),
}

/// The properties `edit.bulkChange` takes.
pub const PROPERTIES: [&str; 6] = ["fontSize", "lineHeight", "cornerRadius", "spacing", "opacity", "color"];

fn change_of(cmd: &str, p: &Value) -> Result<Change> {
    let number = |key: &str| num(p, key).filter(|v| v.is_finite()).ok_or_else(|| bad(cmd, format!("`{key}` must be a number")));
    let positive = |key: &str| number(key).map(|v| v.clamp(0.0, 100_000.0));
    Ok(match req_string(cmd, p, "property")?.as_str() {
        "fontSize" => Change::FontSize(number("from")?, number("to")?.clamp(1.0, 5000.0)),
        "lineHeight" => {
            let of = |key: &str| get(p, key).and_then(line_height).ok_or_else(|| bad(cmd, format!("`{key}`: auto | px | \"150%\"")));
            Change::LineHeight(of("from")?, of("to")?)
        }
        "cornerRadius" => Change::CornerRadius(number("from")?, positive("to")?),
        "spacing" => Change::Spacing(number("from")?, positive("to")?),
        "opacity" => Change::Opacity(number("from")?, number("to")?.clamp(0.0, 1.0)),
        "color" => {
            let of = |key: &str| color(p, key).ok_or_else(|| bad(cmd, format!("`{key}` must be a colour")));
            Change::Color(of("from")?, of("to")?)
        }
        _ => return Err(bad(cmd, format!("`property` must be one of {}", PROPERTIES.join(", ")))),
    })
}

/// Equal as the panels show them (two decimals).
fn near(a: f64, b: f64) -> bool {
    (a - b).abs() < 0.005
}

/// The layers whose own value matched, and those whose value a shared style or variable sets.
#[derive(Default)]
struct Hits {
    own: BTreeSet<NodeId>,
    linked: BTreeSet<NodeId>,
}

impl Hits {
    /// Note a match on `id`; whether it is to be changed.
    fn note(&mut self, id: NodeId, linked: bool, with_linked: bool) -> bool {
        if linked { &mut self.linked } else { &mut self.own }.insert(id);
        !linked || with_linked
    }
}

/// Change `slots` of `id` that are `from` to `to`; each comes with whether a variable sets it.
fn swap_numbers<'a>(id: NodeId, slots: impl Iterator<Item = (&'a mut f64, bool)>, (from, to): (f64, f64), with_linked: bool, hits: &mut Hits) {
    for (slot, linked) in slots {
        if near(*slot, from) && hits.note(id, linked, with_linked) {
            *slot = to;
        }
    }
}

fn change_layers(doc: &mut Document, ids: &[NodeId], change: Change, with_linked: bool, hits: &mut Hits) -> Result<()> {
    if let Change::Color(from, to) = change {
        return change_colors(doc, ids, from, to, with_linked, hits);
    }
    for &id in ids {
        let Some(n) = doc.node(id) else { continue };
        let bound = |keys: &[&str]| keys.iter().any(|k| n.bound.contains_key(*k));
        // Only a layer that has the value is copied and written back.
        match change {
            Change::FontSize(from, to) => {
                let linked = bound(&["fontSize"]);
                let edit = TextEdit { is: &|s| near(s.font_size, from), set: &|s| s.font_size = to };
                if let Some(n) = change_text(doc, n, linked, with_linked, hits, &edit) {
                    *doc.get_mut(id)? = n;
                }
            }
            Change::LineHeight(from, to) => {
                let linked = bound(&["lineHeight"]);
                let same = |a: LineHeight| match (a, from) {
                    (LineHeight::Auto, LineHeight::Auto) => true,
                    (LineHeight::Pixels(a), LineHeight::Pixels(b)) | (LineHeight::Percent(a), LineHeight::Percent(b)) => near(a, b),
                    _ => false,
                };
                let edit = TextEdit { is: &|s| same(s.line_height), set: &|s| s.line_height = to };
                if let Some(n) = change_text(doc, n, linked, with_linked, hits, &edit) {
                    *doc.get_mut(id)? = n;
                }
            }
            Change::CornerRadius(from, to) => {
                // shortcut: a vector's points keep their own radii; change them here when asked for.
                let rounds = n.kind.has_corner_radius() && !matches!(n.kind, NodeKind::Vector { .. });
                if !rounds || !n.corners.radii.iter().any(|r| near(*r, from)) {
                    continue;
                }
                let linked = ["topLeftRadius", "topRightRadius", "bottomRightRadius", "bottomLeftRadius"].map(|k| bound(&["cornerRadius", k]));
                swap_numbers(id, doc.get_mut(id)?.corners.radii.iter_mut().zip(linked), (from, to), with_linked, hits);
            }
            Change::Spacing(from, to) => {
                let Some(l) = &n.layout else { continue };
                // An auto gap and the gap between lines that don't wrap aren't in use.
                let gap =
                    !matches!(l.main_align, MainAlign::SpaceBetween | MainAlign::SpaceAround | MainAlign::SpaceEvenly) || l.mode == LayoutMode::Grid;
                let cross = l.wrap || l.mode == LayoutMode::Grid;
                let used = [(gap, l.gap), (cross, l.cross_gap)];
                if !used.iter().any(|(on, v)| *on && near(*v, from)) && !l.padding.iter().any(|v| near(*v, from)) {
                    continue;
                }
                let gaps = [bound(&["gap", "columnGap"]), bound(&["crossGap", "rowGap"])];
                let sides = [
                    ("paddingTop", "paddingVertical"),
                    ("paddingRight", "paddingHorizontal"),
                    ("paddingBottom", "paddingVertical"),
                    ("paddingLeft", "paddingHorizontal"),
                ]
                .map(|(side, pair)| bound(&["padding", side, pair]));
                let Some(l) = &mut doc.get_mut(id)?.layout else { continue };
                let gaps =
                    [(gap, &mut l.gap, gaps[0]), (cross, &mut l.cross_gap, gaps[1])].into_iter().filter(|g| g.0).map(|(_, v, linked)| (v, linked));
                swap_numbers(id, gaps.chain(l.padding.iter_mut().zip(sides)), (from, to), with_linked, hits);
            }
            Change::Opacity(from, to) => {
                if matches!(n.kind, NodeKind::Slice) || !near(f64::from(n.opacity), from) {
                    continue;
                }
                if hits.note(id, bound(&["opacity"]), with_linked) {
                    doc.get_mut(id)?.opacity = to as f32;
                }
            }
            Change::Color(..) => {}
        }
    }
    Ok(())
}

/// Which characters a text change is for, and the change.
struct TextEdit<'a> {
    is: &'a dyn Fn(&TextStyle) -> bool,
    set: &'a dyn Fn(&mut TextStyle),
}

/// Text layer `n` with `edit` made, when it changes. `bound`: a variable sets the value.
fn change_text(doc: &Document, n: &Node, bound: bool, with_linked: bool, hits: &mut Hits, edit: &TextEdit) -> Option<Node> {
    let NodeKind::Text(t) = &n.kind else { return None };
    let spans = t.spans();
    if !spans.iter().any(|(_, _, s)| (edit.is)(s)) {
        return None;
    }
    // The text styles whose own value is the one looked for: their characters have it from them.
    let ids: BTreeSet<&StyleId> = spans.iter().filter_map(|(_, _, s)| s.style_id.as_ref()).collect();
    let gives = |id: &&StyleId| {
        doc.style(id).is_some_and(|st| matches!(&*style_vars::kind_for(doc, st, n.id), StyleKind::Text { style, .. } if (edit.is)(style)))
    };
    let givers: BTreeSet<StyleId> = ids.into_iter().filter(gives).cloned().collect();
    let linked = |s: &TextStyle| bound || s.style_id.as_ref().is_some_and(|id| givers.contains(id));
    let mut change = false;
    for (_, _, s) in spans.iter().filter(|(_, _, s)| (edit.is)(s)) {
        change |= hits.note(n.id, linked(s), with_linked);
    }
    change.then(|| {
        let mut n = n.clone();
        if let NodeKind::Text(t) = &mut n.kind {
            let len = t.char_count();
            t.restyle(0, len, |s| {
                if (edit.is)(s) && (with_linked || !linked(s)) {
                    (edit.set)(s);
                }
            });
        }
        n
    })
}

/// `paint` with `from` (any opacity) as `to`, when it shows it.
fn recolored(paint: &Paint, from: Color, to: Color) -> Option<Paint> {
    let rgb = |c: Color| c.to_rgba8().first_chunk::<3>().copied();
    let mut paint = paint.clone();
    let mut hit = false;
    let mut swap = |c: &mut Color| {
        if rgb(*c) == rgb(from) {
            *c = to.with_alpha(c.a);
            hit = true;
        }
    };
    match &mut paint.kind {
        PaintKind::Solid { color } => swap(color),
        PaintKind::Gradient(g) => g.stops.iter_mut().for_each(|s| swap(&mut s.color)),
        _ => {}
    }
    hit.then_some(paint)
}

fn change_colors(doc: &mut Document, ids: &[NodeId], from: Color, to: Color, with_linked: bool, hits: &mut Hits) -> Result<()> {
    let ids: BTreeSet<NodeId> = ids.iter().copied().collect();
    let roots: Vec<NodeId> = ids.iter().copied().collect();
    for found in collect(doc, &roots) {
        let Some(paint) = recolored(&found.paint, from, to) else { continue };
        for target in found.targets.iter().filter(|t| ids.contains(&t.id)) {
            let list = if target.fills { BoundList::Fills } else { BoundList::Strokes };
            let bound_stop = doc.node(target.id).is_some_and(|n| {
                n.bound.keys().filter_map(|k| list_binding(k)).any(|(l, i, field)| l == list && i == target.index && stop_binding(field).is_some())
            });
            let linked = found.style.is_some() || found.variable.is_some() || bound_stop;
            if hits.note(target.id, linked, with_linked) {
                put_paint(doc, "edit.bulkChange", target, &paint)?;
            }
        }
    }
    Ok(())
}

/// How many layers `edit.bulkChange` with `p` changes, and how many match through a shared style or
/// variable; nothing changes.
pub fn count(s: &Session, p: &Value) -> Result<(usize, usize)> {
    const CMD: &str = "edit.bulkChange";
    let change = change_of(CMD, p)?;
    let with_linked = boolean(p, "linked").unwrap_or(false);
    let (_, roots, ..) = scope_of(s, CMD, p)?;
    let mut doc = s.doc()?.clone();
    let ids = layers_under(&doc, &roots);
    let mut hits = Hits::default();
    change_layers(&mut doc, &ids, change, with_linked, &mut hits)?;
    let layers = if with_linked { hits.own.union(&hits.linked).count() } else { hits.own.len() };
    Ok((layers, hits.linked.len()))
}

fn bulk_change(s: &mut Session, p: &Value) -> Result<Value> {
    const CMD: &str = "edit.bulkChange";
    // Counted first, before main components change their instances.
    let (layers, linked) = count(s, p)?;
    if !boolean(p, "dryRun").unwrap_or(false) {
        let change = change_of(CMD, p)?;
        let with_linked = boolean(p, "linked").unwrap_or(false);
        let (_, roots, ..) = scope_of(s, CMD, p)?;
        let mut doc = s.doc()?.clone();
        mains_first(&mut doc, &roots, |doc, ids| change_layers(doc, ids, change, with_linked, &mut Hits::default()))?;
        commit(s, doc)?;
    }
    Ok(json!({"layers": layers, "linked": linked}))
}

pub fn specs() -> Vec<CommandSpec> {
    vec![
        spec!(
            "text.replaceFonts",
            "Replace fonts",
            "{fonts: {\"Old family\": \"New family\"}, scope?: selection|page|document (default: selection when something is selected, else page), ids?: [layer ids] (instead of scope)}  sets all text in the old families in the new ones, each character in the nearest weight and slant the new family has; `document` also changes the file's own text styles and font family variables (library ones stay) → {layers, styles, variables, warnings}",
            true,
            replace_fonts
        ),
        spec!(
            "edit.bulkChange",
            "Bulk change",
            "{property: fontSize|lineHeight|cornerRadius|spacing|opacity|color, from, to, scope?: selection|page|document (default: selection when something is selected, else page), ids?: [layer ids] (instead of scope), linked?: bool (also change, and unlink, values a shared style or variable sets; default false), dryRun?: bool}  changes every matching value: spacing is auto layout gaps and padding, opacity 0..1, lineHeight auto, px or \"150%\", color fills, strokes, text and gradient stops, each keeping its opacity → {layers (that change), linked (that match through a style or variable)}",
            true,
            bulk_change
        ),
    ]
}
