//! Edit ▸ Check accessibility: what `design.audit` finds with its accessibility preset (low
//! contrast, small text, cut-off text, small tap targets) in the selection, page or file. A click
//! on a problem shows its layer; Fix repairs the ones that can be without guessing.

use egui::{Align2, Context, CornerRadius, RichText, Sense, vec2};
use neoxe_doc::NodeId;
use serde_json::{Value, json};

use super::{Scope, floating, scope_tabs};
use crate::FigApp;
use crate::i18n::{tr, trf, trn};
use crate::theme::{Tokens, regular, semibold};
use crate::widgets;

const WIDTH: f32 = 400.0;
const ROW_H: f32 = 40.0;
const FIX_W: f32 = 64.0;

/// One problem of the list.
#[derive(Clone, Debug)]
struct Problem {
    rule: String,
    node: NodeId,
    title: String,
    path: String,
    fixable: bool,
}

/// The window's state: the last check. It stays as it was while the file is edited, until the next.
#[derive(Clone, Debug)]
pub struct Shown {
    /// The document it checked: the window goes when another is in front.
    uid: u64,
    scope: Scope,
    /// The layers checked, in [`Scope::Selection`].
    ids: Vec<NodeId>,
    problems: Vec<Problem>,
    /// The file was too large to check all of it.
    truncated: bool,
}

impl Shown {
    pub fn inspect(&self) -> Value {
        let problems = self.problems.iter().map(|p| json!({"rule": p.rule, "node": p.node, "title": p.title, "fixable": p.fixable}));
        json!({"scope": self.scope.id(), "problems": problems.collect::<Vec<_>>(), "truncated": self.truncated})
    }

    fn params(&self) -> Value {
        match self.scope {
            Scope::Selection => json!({"ids": self.ids, "preset": "accessibility"}),
            scope => json!({"scope": scope.id(), "preset": "accessibility"}),
        }
    }
}

/// Edit ▸ Check accessibility (`dialog.accessibility`): check the selection, or the page without one.
pub fn request(app: &mut FigApp) {
    let scope = Scope::initial(app);
    start(app, scope);
}

fn start(app: &mut FigApp, scope: Scope) {
    let Ok(uid) = app.session.ds().map(|d| d.uid) else { return };
    check(app, Shown { uid, scope, ids: app.session.selection(), problems: Vec::new(), truncated: false });
}

/// Check the layers `shown` is about as they are now, and show what is found.
fn check(app: &mut FigApp, mut shown: Shown) {
    shown.ids = present(app, &shown.ids);
    if shown.scope == Scope::Selection && shown.ids.is_empty() {
        shown.scope = Scope::Page;
    }
    let Some(report) = app.run("design.audit", shown.params()) else { return };
    shown.truncated = report["truncated"].as_bool().unwrap_or(false);
    shown.problems = report["findings"].as_array().into_iter().flatten().filter_map(problem).collect();
    app.ui.accessibility = Some(shown);
}

/// Those of `ids` that are still in the file.
fn present(app: &FigApp, ids: &[NodeId]) -> Vec<NodeId> {
    app.session.doc().map(|d| ids.iter().copied().filter(|i| d.contains(*i)).collect()).unwrap_or_default()
}

fn problem(f: &Value) -> Option<Problem> {
    let rule = f["rule"].as_str()?.to_string();
    let d = &f["details"];
    let number = |key: &str, digits: usize| format!("{:.digits$}", d[key].as_f64().unwrap_or_default());
    let title = match rule.as_str() {
        "color.contrast" => trf("Low contrast: {ratio}:1, needs {needed}:1", &[("ratio", &number("ratio", 2)), ("needed", &number("needed", 1))]),
        "color.gradient-text" => tr("Gradient text can be hard to read").to_string(),
        "type.too-small" => tr("Text smaller than 11 px").to_string(),
        "layout.text-overflow" => tr("Text is cut off or overlaps").to_string(),
        "layout.clipped" => tr("Content is cut off by its frame").to_string(),
        "target.too-small" => {
            trf("Tap target too small: {width} × {height}, needs 24 × 24", &[("width", &number("width", 0)), ("height", &number("height", 0))])
        }
        // A rule added to the preset without words here says what the engine does.
        _ => f["message"].as_str()?.to_string(),
    };
    Some(Problem {
        rule,
        node: NodeId(f["node"].as_u64()?),
        title,
        path: f["path"].as_str().unwrap_or_default().to_string(),
        fixable: f["fixable"].as_bool().unwrap_or(false),
    })
}

/// What was clicked this frame.
enum Click {
    Scope(Scope),
    Again,
    Show(NodeId),
    Fix(Option<Problem>),
}

pub fn show(app: &mut FigApp, ctx: &Context) {
    let Some(shown) = &app.ui.accessibility else { return };
    if app.session.ds().map(|d| d.uid).ok() != Some(shown.uid) {
        app.ui.accessibility = None;
        return;
    }
    let t = Tokens::get(ctx);
    let mut open = true;
    let mut click = None;
    let window = floating(tr("Check accessibility"), ctx).id(egui::Id::unique("Check accessibility"));
    // Beside the left panel, over as little of the canvas as can be.
    window.default_pos(egui::pos2(app.ui.left_width + 72.0, 64.0)).open(&mut open).show(ctx, |ui| {
        ui.set_width(WIDTH);
        if let Some(scope) = scope_tabs(ui, &t, shown.scope) {
            click = Some(Click::Scope(scope));
        }
        ui.add_space(8.0);
        if shown.problems.is_empty() {
            ui.label(tr("No problems found"));
            ui.label(
                RichText::new(tr("Contrast, text size, cut-off text and tap targets were checked.")).color(t.text_secondary).font(regular(11.0)),
            );
        } else {
            ui.label(RichText::new(trn("{n} problems", shown.problems.len(), &[])).color(t.text_secondary));
            ui.add_space(4.0);
            egui::ScrollArea::vertical().id_salt("accessibility").max_height(320.0).show_rows(ui, ROW_H, shown.problems.len(), |ui, range| {
                for p in shown.problems.get(range).into_iter().flatten() {
                    if let Some(c) = row(ui, &t, p) {
                        click = Some(c);
                    }
                }
            });
        }
        if shown.truncated {
            ui.label(RichText::new(tr("This is a very large file: only its first part was checked. Check a page or selection.")).color(t.danger));
        }
        ui.add_space(12.0);
        ui.horizontal(|ui| {
            if widgets::button(ui, tr("Check again"), false, true).clicked() {
                click = Some(Click::Again);
            }
            let fixable = shown.problems.iter().filter(|p| p.fixable).count();
            if fixable > 0 && widgets::button(ui, &trn("Fix {n} problems", fixable, &[]), true, true).clicked() {
                click = Some(Click::Fix(None));
            }
        });
    });
    let again = shown.clone();
    match click {
        Some(Click::Scope(scope)) => start(app, scope),
        Some(Click::Again) => check(app, again),
        Some(Click::Show(id)) if present(app, &[id]).is_empty() => app.toast(tr("That layer is no longer in this file")),
        Some(Click::Show(id)) => {
            app.run("select.set", json!({"ids": [id]}));
            app.run("view.zoomSelection", json!({}));
        }
        Some(Click::Fix(one)) => fix(app, again, one),
        None => {}
    }
    if !open {
        app.ui.accessibility = None;
    }
}

/// Repair one problem, or all of them, then check the same layers again.
fn fix(app: &mut FigApp, shown: Shown, one: Option<Problem>) {
    // One undo step for all of them; a layer deleted since the check is left out.
    let fixable = shown.problems.iter().filter(|p| p.fixable && one.as_ref().is_none_or(|o| (o.node, &o.rule) == (p.node, &p.rule)));
    let ids = present(app, &fixable.clone().map(|p| p.node).collect::<Vec<_>>());
    let rules: Vec<&str> = fixable.map(|p| p.rule.as_str()).collect();
    if ids.is_empty() {
        app.toast(tr("That layer is no longer in this file"));
    } else {
        app.run("design.fix", json!({"ids": ids, "rules": rules, "exact": true, "preset": "accessibility"}));
    }
    check(app, shown);
}

fn row(ui: &mut egui::Ui, t: &Tokens, p: &Problem) -> Option<Click> {
    let mut click = None;
    ui.horizontal(|ui| {
        ui.spacing_mut().item_spacing.x = 4.0;
        let (rect, resp) = ui.allocate_exact_size(vec2(WIDTH - FIX_W - 16.0, ROW_H), Sense::click());
        resp.widget_info(|| egui::WidgetInfo::labeled(egui::Role::Button, true, format!("{}, {}", p.title, p.path)));
        if resp.hovered() || resp.has_focus() {
            ui.painter().rect_filled(rect, CornerRadius::same(5), t.hover);
        }
        let text = |y: f32, text: &str, font: egui::FontId, color| {
            let shown = widgets::elide_font(ui, text, rect.width() - 12.0, font.clone());
            ui.painter().text(egui::pos2(rect.min.x + 6.0, rect.min.y + y), Align2::LEFT_CENTER, shown, font, color);
        };
        text(12.0, &p.title, semibold(11.0), t.text);
        text(28.0, &p.path, regular(11.0), t.text_secondary);
        if resp.on_hover_text(&p.path).clicked() {
            click = Some(Click::Show(p.node));
        }
        if p.fixable && widgets::button(ui, tr("Fix"), false, true).clicked() {
            click = Some(Click::Fix(Some(p.clone())));
        }
    });
    click
}
