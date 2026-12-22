//! Text ▸ Replace fonts: every font family the selection, page or file is set in, each with the
//! family to use instead; one `text.replaceFonts`.

use std::collections::{BTreeMap, BTreeSet};

use egui::{Context, RichText, Sense, vec2};
use serde_json::json;

use super::{Scope, scope_tabs, window};
use crate::FigApp;
use crate::i18n::{tr, trn};
use crate::theme::Tokens;
use crate::typography::font_picker;
use crate::widgets::{self, FIELD_H};

const WIDTH: f32 = 400.0;
const NAME_W: f32 = 184.0;

/// The window's state.
#[derive(Clone, Debug)]
pub struct Shown {
    /// The document it lists: the window goes when another is in front.
    uid: u64,
    scope: Scope,
    /// Each family and how many text layers use it.
    fonts: Vec<(String, usize)>,
    /// Family → the family picked instead.
    picks: BTreeMap<String, String>,
}

pub fn request(app: &mut FigApp) {
    let scope = Scope::initial(app);
    app.ui.replace_fonts = list(app, scope);
}

fn list(app: &FigApp, scope: Scope) -> Option<Shown> {
    let ds = app.session.ds().ok()?;
    let roots = match scope {
        Scope::Selection => Some(app.session.selection()),
        Scope::Page => Some(vec![ds.page]),
        Scope::File => None,
    };
    let within: Option<BTreeSet<_>> = roots.map(|r| neoxe_engine::cmd::bulk::layers_under(&ds.doc, &r).into_iter().collect());
    Some(Shown { uid: ds.uid, scope, fonts: neoxe_engine::fonts::families(&ds.doc, within.as_ref()), picks: BTreeMap::new() })
}

pub fn show(app: &mut FigApp, ctx: &Context) {
    let Some(mut shown) = app.ui.replace_fonts.take() else { return };
    if app.session.ds().map(|d| d.uid).ok() != Some(shown.uid) {
        return;
    }
    let t = Tokens::get(ctx);
    let (mut open, mut cancel, mut apply, mut scope) = (true, false, false, None);
    window(tr("Replace fonts"), ctx).id(egui::Id::unique("Replace fonts")).open(&mut open).show(ctx, |ui| {
        ui.set_width(WIDTH);
        scope = scope_tabs(ui, &t, shown.scope);
        ui.add_space(8.0);
        if shown.fonts.is_empty() {
            ui.label(RichText::new(tr("There is no text here")).color(t.text_secondary));
        }
        egui::ScrollArea::vertical().id_salt("replace_fonts").max_height(320.0).show_rows(ui, FIELD_H, shown.fonts.len(), |ui, range| {
            for (family, layers) in shown.fonts.get(range).into_iter().flatten() {
                ui.push_id(family, |ui| {
                    ui.horizontal(|ui| {
                        let (rect, _) = ui.allocate_exact_size(vec2(NAME_W, FIELD_H), Sense::hover());
                        let mut name = ui.new_child(egui::UiBuilder::new().max_rect(rect).layout(egui::Layout::left_to_right(egui::Align::Center)));
                        let uses = trn("{n} layers", *layers, &[]);
                        name.add(egui::Label::new(family).truncate()).on_hover_text(uses);
                        let picked = shown.picks.get(family);
                        let anchor = widgets::dropdown(ui, picked.map_or(tr("Keep"), String::as_str), WIDTH - NAME_W - 24.0, None);
                        let choice = font_picker(ui, &anchor, picked.or(Some(family)).map(String::as_str), 240.0, |_| false);
                        if let Some(new) = choice.and_then(|c| c.picked) {
                            // Its own family again: keep it.
                            if new == *family {
                                shown.picks.remove(family)
                            } else {
                                shown.picks.insert(family.clone(), new)
                            };
                        }
                    });
                });
            }
        });
        ui.add_space(8.0);
        let note = match shown.scope {
            Scope::File => tr("Text styles and font variables of this file change too."),
            _ => tr("Shared text styles stay as they are."),
        };
        widgets::label(ui, note, t.text_secondary);
        ui.add_space(12.0);
        ui.horizontal(|ui| {
            cancel = widgets::button(ui, tr("Cancel"), false, true).clicked();
            apply = widgets::button(ui, tr("Replace"), true, !shown.picks.is_empty()).clicked();
        });
    });
    if apply {
        replace(app, &shown);
        return;
    }
    if let Some(scope) = scope {
        app.ui.replace_fonts = list(app, scope);
    } else if open && !cancel {
        app.ui.replace_fonts = Some(shown);
    }
}

fn replace(app: &mut FigApp, shown: &Shown) {
    let Some(done) = app.run("text.replaceFonts", json!({"fonts": shown.picks, "scope": shown.scope.id()})) else { return };
    let layers = done["layers"].as_u64().and_then(|n| usize::try_from(n).ok()).unwrap_or(0);
    app.toast(trn("Fonts replaced in {n} layers", layers, &[]));
    for family in shown.picks.values() {
        crate::missing_fonts::fetch(app, family);
    }
}
