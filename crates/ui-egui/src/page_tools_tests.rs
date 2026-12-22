//! The windows that check or change many layers: Check accessibility, Replace fonts, Bulk change.

use egui::{Event, Pos2};
use neoxe_doc::NodeId;
use neoxe_engine::Session;
use serde_json::{Value, json};

use crate::layers_drag_tests::Ui;

fn text(s: &mut Session, words: &str, y: f64, props: Value) -> NodeId {
    let made = s.execute("text.create", &json!({"text": words, "x": 0, "y": y, "props": props})).unwrap();
    neoxe_engine::params::id_of(&made["id"]).unwrap()
}

/// The middle of the text `label` as drawn, if it is shown.
fn find(u: &mut Ui, label: &str) -> Option<Pos2> {
    fn walk(shape: &egui::Shape, label: &str) -> Option<Pos2> {
        match shape {
            egui::Shape::Text(t) if t.galley.text() == label => Some(t.visual_bounding_rect().center()),
            egui::Shape::Vec(v) => v.iter().find_map(|s| walk(s, label)),
            _ => None,
        }
    }
    u.frame(vec![]);
    u.frame_output(vec![]).shapes.iter().rev().find_map(|s| walk(&s.shape, label))
}

fn click(u: &mut Ui, label: &str) {
    let at = find(u, label).unwrap_or_else(|| panic!("`{label}` isn't shown"));
    u.frame(vec![Event::PointerMoved(at)]);
    u.button(at, true);
    u.button(at, false);
}

fn escape(u: &mut Ui) {
    u.frame(vec![Event::Key { key: egui::Key::Escape, physical_key: None, pressed: true, repeat: false, modifiers: egui::Modifiers::NONE }]);
}

fn undo_steps(u: &Ui) -> usize {
    u.app.session.ds().unwrap().history.undo.len()
}

#[test]
fn the_accessibility_window_shows_fixes_and_survives_deleted_layers() {
    let mut s = Session::new();
    s.execute("node.create", &json!({"type": "frame", "x": 0, "y": 0, "width": 400, "height": 300, "props": {"fills": ["#ffffff"]}})).unwrap();
    let frame = s.selection();
    let pale = text(&mut s, "Pale", 20.0, json!({"fontSize": 16, "fills": ["#cccccc"]}));
    s.execute("node.reparent", &json!({"ids": [pale], "parent": frame[0]})).unwrap();
    s.execute("select.set", &json!({"ids": []})).unwrap();
    let mut u = Ui::new(s);
    crate::menus::invoke(&mut u.app, "design.checkAccessibility");
    let shown = u.app.inspect()["accessibility"].clone();
    assert_eq!(shown["scope"], "page");
    let title = shown["problems"][0]["title"].as_str().unwrap().to_string();
    assert!(title.starts_with("Low contrast"), "{shown}");
    click(&mut u, &title);
    assert_eq!(u.app.session.selection(), [pale]);
    let before = undo_steps(&u);
    click(&mut u, "Fix");
    assert_eq!(u.app.inspect()["accessibility"]["problems"], json!([]));
    assert_eq!(undo_steps(&u), before + 1);
    // The list is as old as its check: a layer deleted since is left alone.
    u.app.run("edit.undo", json!({}));
    click(&mut u, "Check again");
    u.app.run("edit.delete", json!({"ids": [pale]}));
    let before = undo_steps(&u);
    click(&mut u, &title);
    assert_eq!((u.app.ui.last_error.clone(), undo_steps(&u)), (None, before));
    click(&mut u, "Fix");
    assert_eq!((u.app.ui.last_error.clone(), undo_steps(&u)), (None, before));
    assert_eq!(u.app.inspect()["accessibility"]["problems"], json!([]));
    escape(&mut u);
    assert_eq!(u.app.inspect()["accessibility"], Value::Null);
}

#[test]
fn bulk_change_counts_as_the_file_changes_and_applies_once() {
    let mut s = Session::new();
    let a = text(&mut s, "One", 0.0, json!({"fontSize": 12}));
    let b = text(&mut s, "Two", 40.0, json!({"fontSize": 12}));
    s.execute("select.set", &json!({"ids": []})).unwrap();
    let mut u = Ui::new(s);
    crate::menus::invoke(&mut u.app, "edit.bulkChange");
    let shown = u.app.ui.bulk_change.as_mut().unwrap();
    (shown.from, shown.to) = ("12".into(), "15".into());
    assert!(find(&mut u, "2 layers will change").is_some());
    u.app.run("node.set", json!({"id": b, "fontSize": 13}));
    assert!(find(&mut u, "1 layer will change").is_some(), "counted again");
    let before = undo_steps(&u);
    click(&mut u, "Change");
    assert!(u.app.ui.bulk_change.is_none());
    let size = |u: &Ui, id| u.app.session.doc().unwrap().node(id).unwrap().kind.text().unwrap().style.font_size;
    assert_eq!((size(&u, a), size(&u, b), undo_steps(&u)), (15.0, 13.0, before + 1));
}

#[test]
fn replace_fonts_lists_the_scope_s_families() {
    let mut s = Session::new();
    text(&mut s, "One", 0.0, json!({"fontFamily": "Old Sans"}));
    s.execute("page.add", &json!({})).unwrap();
    text(&mut s, "Two", 0.0, json!({"fontFamily": "Other Serif"}));
    s.execute("select.set", &json!({"ids": []})).unwrap();
    let mut u = Ui::new(s);
    crate::menus::invoke(&mut u.app, "text.replaceFonts");
    assert!(find(&mut u, "Other Serif").is_some());
    assert!(find(&mut u, "Old Sans").is_none());
    click(&mut u, "The whole file");
    assert!(find(&mut u, "Old Sans").is_some());
    escape(&mut u);
    assert!(u.app.ui.replace_fonts.is_none());
}

/// The color vision preview: whites and greys stay, and red and green come closer without red
/// (a person without red-sensitive cones confuses them).
#[test]
fn color_vision_is_simulated() {
    use neoxe_engine::Vision;
    let seen = |rgb: [u8; 3], v| crate::render_worker::seen_as(egui::Color32::from_rgb(rgb[0], rgb[1], rgb[2]), v).to_array();
    let apart = |a: [u8; 4], b: [u8; 4]| a.iter().zip(b).map(|(a, b)| i32::from(a.abs_diff(b)).pow(2)).sum::<i32>();
    for (_, v) in Vision::ALL {
        for grey in [0, 128, 255] {
            assert!(seen([grey; 3], v).iter().take(3).all(|c| c.abs_diff(grey) <= 2), "{v:?} {grey}");
        }
    }
    let (red, green) = ([200, 60, 60], [60, 140, 60]);
    assert!(apart(seen(red, Vision::Protanopia), seen(green, Vision::Protanopia)) < apart([200, 60, 60, 0], [60, 140, 60, 0]) / 2);
    let [r, g, b, _] = seen(red, Vision::Grayscale);
    assert!(r == g && g == b);
}
