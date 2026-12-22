//! Edits over many layers at once: `text.replaceFonts` and `edit.bulkChange`.

use neoxe_doc::{LineHeight, Node, NodeId, NodeKind, TextData};
use serde_json::{Value, json};

use crate::Session;
use crate::params::id_of;

fn ex(s: &mut Session, cmd: &str, p: Value) -> Value {
    s.execute(cmd, &p).unwrap_or_else(|e| panic!("{cmd}: {e}"))
}

fn id(v: &Value) -> NodeId {
    id_of(&v["id"]).unwrap()
}

fn node(s: &Session, id: NodeId) -> &Node {
    s.doc().unwrap().node(id).unwrap()
}

fn text(s: &Session, id: NodeId) -> &TextData {
    node(s, id).kind.text().unwrap()
}

fn steps(s: &Session) -> usize {
    s.ds().unwrap().history.undo.len()
}

fn label(s: &mut Session, text: &str, props: Value) -> NodeId {
    id(&ex(s, "text.create", json!({"text": text, "x": 0, "y": 0, "props": props})))
}

/// A component holding a text, with one instance: (component, its text, the instance's text).
fn component(s: &mut Session, props: Value) -> (NodeId, NodeId, NodeId) {
    let f = id(&ex(s, "node.create", json!({"type": "frame", "x": 0, "y": 0, "width": 200, "height": 80})));
    let t = id(&ex(s, "text.create", json!({"text": "Label", "x": 0, "y": 0, "parent": f, "props": props})));
    ex(s, "component.create", json!({"ids": [f]}));
    let main = s.doc().unwrap().node(t).unwrap().parent.unwrap();
    let copy = id(&ex(s, "instance.create", json!({"component": main, "x": 400, "y": 0})));
    let copied = node(s, copy).children[0];
    (main, t, copied)
}

#[test]
fn replacing_a_font_changes_only_its_letters_in_one_step() {
    let mut s = Session::new();
    let t = label(&mut s, "Bold plain other", json!({"fontFamily": "Old Sans"}));
    ex(&mut s, "text.style", json!({"id": t, "start": 0, "end": 4, "fontStyle": "Bold"}));
    ex(&mut s, "text.style", json!({"id": t, "start": 11, "end": 16, "fontFamily": "Kept Serif"}));
    let before = steps(&s);
    let r = ex(&mut s, "text.replaceFonts", json!({"fonts": {"old sans": "Inter"}}));
    assert_eq!(r["layers"], 1, "{r}");
    let families: Vec<&str> = text(&s, t).spans().iter().map(|(_, _, st)| st.font_family.as_str()).collect();
    assert_eq!(families, ["Inter", "Inter", "Kept Serif"]);
    assert_eq!(text(&s, t).style_at(0).weight(), 700, "bold stays bold");
    assert_eq!(steps(&s), before + 1);
    // Again: nothing uses it any more, so there is nothing to undo.
    assert_eq!(ex(&mut s, "text.replaceFonts", json!({"fonts": {"Old Sans": "Inter"}}))["layers"], 0);
    assert_eq!(steps(&s), before + 1);
    ex(&mut s, "edit.undo", json!({}));
    assert_eq!(text(&s, t).style_at(0).font_family, "Old Sans");
}

#[test]
fn a_new_family_keeps_italic_letters_italic() {
    let styles = ["Regular", "Bold", "Bold Italic", "Italic"].map(String::from);
    let mut st = neoxe_doc::TextStyle { font_style: "Semi Bold Italic".into(), ..Default::default() };
    crate::cmd::props::set_family(&mut st, "Other", &styles);
    assert_eq!((st.font_family.as_str(), st.font_style.as_str()), ("Other", "Bold Italic"));
}

#[test]
fn replacing_a_font_in_the_file_changes_text_styles_and_variables_and_keeps_links() {
    let mut s = Session::new();
    let styled = label(&mut s, "Styled", json!({"fontFamily": "Old Sans"}));
    let style = ex(&mut s, "style.create", json!({"type": "text", "name": "Body", "from": styled}))["id"].as_str().unwrap().to_string();
    ex(&mut s, "style.apply", json!({"ids": [styled], "style": style}));
    let bound = label(&mut s, "Bound", json!({}));
    ex(&mut s, "variable.createCollection", json!({"name": "Type"}));
    ex(&mut s, "variable.create", json!({"collection": "Type", "name": "family", "type": "string", "value": "Old Sans"}));
    ex(&mut s, "variable.bind", json!({"ids": [bound], "field": "fontFamily", "variable": "family"}));
    assert_eq!(text(&s, bound).style.font_family, "Old Sans");
    // On the page only: the shared style stays, and the text keeps its link with the font on top.
    ex(&mut s, "text.replaceFonts", json!({"fonts": {"Old Sans": "Inter"}, "scope": "page"}));
    let family = |s: &Session| match &s.doc().unwrap().style(&style).unwrap().kind {
        neoxe_doc::StyleKind::Text { style, .. } => style.font_family.clone(),
        _ => String::new(),
    };
    assert_eq!((family(&s).as_str(), text(&s, styled).style.font_family.as_str()), ("Old Sans", "Inter"));
    assert!(!node(&s, bound).bound.contains_key("fontFamily"));
    ex(&mut s, "edit.undo", json!({}));
    let r = ex(&mut s, "text.replaceFonts", json!({"fonts": {"Old Sans": "Inter"}, "scope": "document"}));
    assert_eq!((&r["layers"], &r["styles"], &r["variables"]), (&json!(2), &json!(1), &json!(1)), "{r}");
    assert_eq!((family(&s).as_str(), text(&s, styled).style.font_family.as_str()), ("Inter", "Inter"));
    assert_eq!(text(&s, styled).style.style_id.as_deref(), Some(style.as_str()));
    assert_eq!(text(&s, bound).style.font_family, "Inter");
    assert!(node(&s, bound).bound.contains_key("fontFamily"), "the variable changed, so the layer follows it");
    assert!(crate::fonts::families(s.doc().unwrap(), None).iter().all(|(f, _)| f != "Old Sans"));
}

#[test]
fn an_instance_follows_its_main_component_without_an_override() {
    let mut s = Session::new();
    let (main, t, copy) = component(&mut s, json!({"fontFamily": "Old Sans", "fontSize": 12}));
    ex(&mut s, "text.replaceFonts", json!({"fonts": {"Old Sans": "Inter"}, "scope": "page"}));
    ex(&mut s, "edit.bulkChange", json!({"property": "fontSize", "from": 12, "to": 14, "scope": "page"}));
    for i in [t, copy] {
        assert_eq!((text(&s, i).style.font_family.as_str(), text(&s, i).style.font_size), ("Inter", 14.0));
    }
    assert!(node(&s, copy).overrides.is_empty(), "{:?}", node(&s, copy).overrides);
    ex(&mut s, "node.set", json!({"id": t, "fontSize": 20}));
    assert_eq!(text(&s, copy).style.font_size, 20.0, "still follows");
    // Only the instance in scope: it gets the change of its own.
    let instance = node(&s, copy).parent.unwrap();
    ex(&mut s, "edit.bulkChange", json!({"property": "fontSize", "from": 20, "to": 30, "ids": [instance]}));
    assert_eq!((text(&s, t).style.font_size, text(&s, copy).style.font_size), (20.0, 30.0));
    assert!(node(&s, copy).overrides.contains("textStyle"));
    assert!(s.doc().unwrap().contains(main));
}

#[test]
fn bulk_change_counts_first_and_leaves_shared_values() {
    let mut s = Session::new();
    let own = label(&mut s, "Own", json!({"fontSize": 12}));
    let styled = label(&mut s, "Styled", json!({"fontSize": 12}));
    let style = ex(&mut s, "style.create", json!({"type": "text", "name": "Body", "from": styled}))["id"].clone();
    ex(&mut s, "style.apply", json!({"ids": [styled], "style": style}));
    let p = json!({"property": "fontSize", "from": 12, "to": 13, "scope": "page"});
    let mut dry = p.clone();
    dry["dryRun"] = json!(true);
    let before = steps(&s);
    assert_eq!(ex(&mut s, "edit.bulkChange", dry), json!({"layers": 1, "linked": 1}));
    assert_eq!((steps(&s), text(&s, own).style.font_size), (before, 12.0));
    assert_eq!(ex(&mut s, "edit.bulkChange", p.clone()), json!({"layers": 1, "linked": 1}));
    assert_eq!((text(&s, own).style.font_size, text(&s, styled).style.font_size), (13.0, 12.0));
    let mut all = p.clone();
    all["linked"] = json!(true);
    assert_eq!(ex(&mut s, "edit.bulkChange", all)["layers"], 1);
    assert_eq!(text(&s, styled).style.font_size, 13.0);
}

#[test]
fn bulk_change_reaches_every_property() {
    let mut s = Session::new();
    let f = id(&ex(
        &mut s,
        "node.create",
        json!({"type": "frame", "x": 0, "y": 0, "width": 200, "height": 200, "props": {
            "layout": "vertical", "gap": 8, "padding": [8, 10, 8, 10], "cornerRadius": [4, 4, 0, 0], "opacity": 0.5, "fills": ["#ff000080"]}}),
    ));
    let t = id(&ex(
        &mut s,
        "text.create",
        json!({"text": "Two colors", "x": 0, "y": 0, "parent": f, "props": {"lineHeight": "150%", "fills": ["#00ff00"]}}),
    ));
    ex(&mut s, "text.style", json!({"id": t, "start": 0, "end": 3, "textFills": ["#ff0000"]}));
    let mut change = |property: &str, from: Value, to: Value| {
        let r = ex(&mut s, "edit.bulkChange", json!({"property": property, "from": from, "to": to, "scope": "page"}));
        assert!(r["layers"].as_u64().unwrap() >= 1, "{property}: {r}");
    };
    change("spacing", json!(8), json!(12));
    change("cornerRadius", json!(4), json!(6));
    change("opacity", json!(0.5), json!(0.8));
    change("lineHeight", json!("150%"), json!(20));
    change("color", json!("#ff0000"), json!("#0000ff"));
    let n = node(&s, f);
    let l = n.layout.as_ref().unwrap();
    assert_eq!((l.gap, l.padding), (12.0, [12.0, 10.0, 12.0, 10.0]));
    assert_eq!(n.corners.radii, [6.0, 6.0, 0.0, 0.0]);
    assert!((n.opacity - 0.8).abs() < 1e-6);
    let paint = |p: &neoxe_color::Paint| match &p.kind {
        neoxe_color::PaintKind::Solid { color } => (color.with_alpha(1.0).to_hex(), (p.opacity * color.a * 255.0).round()),
        _ => Default::default(),
    };
    assert_eq!(paint(&n.fills[0]).1, 128.0, "the opacity stays");
    assert!(paint(&n.fills[0]).0.eq_ignore_ascii_case("0000ff"), "{:?}", n.fills);
    assert_eq!(text(&s, t).style_at(5).line_height, LineHeight::Pixels(20.0));
    let NodeKind::Text(td) = &node(&s, t).kind else { panic!() };
    assert!(paint(&td.style_at(0).fills.as_ref().unwrap()[0]).0.eq_ignore_ascii_case("0000ff"));
    assert!(paint(&node(&s, t).fills[0]).0.eq_ignore_ascii_case("00ff00"), "other letters keep theirs");
}
