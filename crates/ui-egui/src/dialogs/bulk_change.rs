//! Edit ▸ Bulk change: one value of a property (text size, colour, spacing…) changed to another
//! wherever the selection, page or file has it; how many layers match shows before it is applied.

use egui::{Color32, Context, CornerRadius, RichText, Sense, vec2};
use serde_json::{Value, json};

use super::{Scope, scope_tabs, window};
use crate::FigApp;
use crate::i18n::{tr, tr_noop, trn};
use crate::theme::Tokens;
use crate::typography::parse_line_height;
use crate::widgets;

const WIDTH: f32 = 340.0;

/// The engine's property ids and their labels.
const PROPERTIES: [(&str, &str); 6] = [
    ("fontSize", tr_noop("Text size")),
    ("lineHeight", tr_noop("Line height")),
    ("cornerRadius", tr_noop("Corner radius")),
    ("spacing", tr_noop("Spacing")),
    ("opacity", tr_noop("Opacity")),
    ("color", tr_noop("Color")),
];

/// The window's state.
#[derive(Clone, Debug)]
pub struct Shown {
    /// The document it is about: the window goes when another is in front.
    uid: u64,
    scope: Scope,
    property: &'static str,
    /// As typed.
    pub(crate) from: String,
    pub(crate) to: String,
    /// Also values a shared style or variable sets.
    linked: bool,
    /// The last count, (that match, that match through a style or variable), and what it counted:
    /// the file as it was and the command.
    counted: Option<(u64, Value, (usize, usize))>,
}

pub fn request(app: &mut FigApp) {
    let Ok(uid) = app.session.ds().map(|d| d.uid) else { return };
    let scope = Scope::initial(app);
    app.ui.bulk_change = Some(Shown { uid, scope, property: "fontSize", from: String::new(), to: String::new(), linked: false, counted: None });
}

/// What was typed as the engine takes it.
fn value(property: &str, typed: &str) -> Option<Value> {
    let typed = typed.trim();
    match property {
        "" => None,
        _ if typed.is_empty() => None,
        "lineHeight" => parse_line_height(typed, None),
        "color" => neoxe_color::Color::from_hex_or_name(typed).or_else(|| neoxe_color::Color::parse_css(typed)).map(|c| json!(c.to_css_hex())),
        "opacity" => widgets::eval(typed.trim_end_matches('%').trim(), None).map(|v| json!(v / 100.0)),
        _ => widgets::eval(typed.trim_end_matches("px").trim(), None).map(|v| json!(v)),
    }
}

/// `edit.bulkChange` as the fields describe it; none until both values are given.
fn params(s: &Shown) -> Option<Value> {
    let (from, to) = (value(s.property, &s.from)?, value(s.property, &s.to)?);
    Some(json!({"property": s.property, "from": from, "to": to, "scope": s.scope.id(), "linked": s.linked}))
}

pub fn show(app: &mut FigApp, ctx: &Context) {
    let Some(mut shown) = app.ui.bulk_change.take() else { return };
    if app.session.ds().map(|d| d.uid).ok() != Some(shown.uid) {
        return;
    }
    let t = Tokens::get(ctx);
    let params = params(&shown);
    let count = params.as_ref().map(|p| count(app, &mut shown, p));
    let ready = count.is_some_and(|c| c.0 > 0);
    let (mut open, mut cancel, mut apply) = (true, false, false);
    window(tr("Bulk change"), ctx).id(egui::Id::unique("Bulk change")).open(&mut open).show(ctx, |ui| {
        ui.set_width(WIDTH);
        if let Some(scope) = scope_tabs(ui, &t, shown.scope) {
            shown.scope = scope;
        }
        ui.add_space(8.0);
        let label = PROPERTIES.iter().find(|p| p.0 == shown.property).map_or("", |p| p.1);
        let menu = widgets::dropdown(ui, tr(label), WIDTH, None);
        egui::Popup::menu(&menu).width(WIDTH).style(crate::right::menu_style).show(|ui| {
            for (id, label) in PROPERTIES {
                if crate::right::menu_item(ui, tr(label), "") && id != shown.property {
                    (shown.property, shown.from, shown.to) = (id, String::new(), String::new());
                }
            }
        });
        ui.add_space(8.0);
        let mut enter = false;
        let hint = match shown.property {
            "lineHeight" => "24, 150%, auto",
            "opacity" => "100%",
            "color" => "#0D99FF",
            _ => "16",
        };
        for (label, typed) in [(tr("From"), &mut shown.from), (tr("To"), &mut shown.to)] {
            ui.horizontal(|ui| {
                let name = ui.add_sized(vec2(60.0, widgets::FIELD_H), egui::Label::new(label));
                let field = ui.add(egui::TextEdit::singleline(typed).hint_text(hint).desired_width(180.0)).labelled_by(name.id);
                widgets::select_all_on_focus(ui, &field, typed);
                enter |= field.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter));
                if shown.property == "color"
                    && let Some(c) = value("color", typed).as_ref().and_then(Value::as_str).and_then(neoxe_color::Color::from_hex)
                {
                    let (rect, _) = ui.allocate_exact_size(vec2(18.0, 18.0), Sense::hover());
                    let [r, g, b, _] = c.to_rgba8();
                    ui.painter().rect_filled(rect, CornerRadius::same(4), Color32::from_rgb(r, g, b));
                }
            });
        }
        ui.add_space(4.0);
        if widgets::checkbox(ui, shown.linked, tr("Also change linked values")) {
            shown.linked = !shown.linked;
        }
        ui.add_space(4.0);
        let found = match count {
            None => tr("Type the value to look for and the new one").to_string(),
            Some((n, _)) => trn("{n} layers will change", n, &[]),
        };
        ui.label(RichText::new(found).color(t.text_secondary));
        if let Some((_, linked)) = count.filter(|c| c.1 > 0 && !shown.linked) {
            ui.label(RichText::new(trn("{n} more get this value from a shared style or variable", linked, &[])).color(t.text_secondary));
        }
        ui.add_space(12.0);
        ui.horizontal(|ui| {
            cancel = widgets::button(ui, tr("Cancel"), false, true).clicked();
            apply = (widgets::button(ui, tr("Change"), true, ready).clicked() || enter) && ready;
        });
    });
    if apply && let Some(p) = params {
        if let Some(n) = app.run("edit.bulkChange", p).and_then(|r| r["layers"].as_u64()) {
            app.toast(trn("{n} layers changed", usize::try_from(n).unwrap_or(0), &[]));
        }
        return;
    }
    if open && !cancel {
        app.ui.bulk_change = Some(shown);
    }
}

/// How many layers `params` changes, counted again only when it or the file is another than before.
fn count(app: &FigApp, shown: &mut Shown, params: &Value) -> (usize, usize) {
    let mut key = params.clone();
    if shown.scope == Scope::Selection {
        key["ids"] = json!(app.session.selection());
    }
    let revision = app.session.ds().map(|d| d.revision).unwrap_or_default();
    match &shown.counted {
        Some((r, k, n)) if (*r, k) == (revision, &key) => *n,
        _ => {
            let n = neoxe_engine::cmd::bulk::count(&app.session, params).unwrap_or_default();
            shown.counted = Some((revision, key, n));
            n
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_values_are_read_in_the_property_s_unit() {
        assert_eq!(value("fontSize", " 12px "), Some(json!(12.0)));
        assert_eq!(value("opacity", "50%"), Some(json!(0.5)));
        assert_eq!(value("opacity", "50"), Some(json!(0.5)));
        assert_eq!(value("lineHeight", "150%"), Some(json!("150%")));
        assert_eq!(value("color", "fff"), Some(json!("#FFFFFF")));
        assert_eq!(value("color", "not a color"), None);
        assert_eq!(value("cornerRadius", ""), None);
    }
}
