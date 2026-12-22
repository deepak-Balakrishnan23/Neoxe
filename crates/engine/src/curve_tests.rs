//! Curved text (`text.curve`).

use neoxe_doc::{Node, NodeId, TextData};
use serde_json::{Value, json};

use crate::Session;
use crate::cmd::curve::amount;
use crate::params::id_of;

fn ex(s: &mut Session, cmd: &str, p: Value) -> Value {
    s.execute(cmd, &p).unwrap_or_else(|e| panic!("{cmd}: {e}"))
}

fn node(s: &Session, id: NodeId) -> &Node {
    s.doc().unwrap().node(id).unwrap()
}

fn text(s: &Session, id: NodeId) -> &TextData {
    node(s, id).kind.text().unwrap()
}

fn label(s: &mut Session, text: &str, props: Value) -> NodeId {
    id_of(&ex(s, "text.create", json!({"text": text, "x": 50, "y": 70, "props": props}))["id"]).unwrap()
}

/// Text needs a font to have a width. False: this computer has none (the test is skipped).
fn fonts() -> bool {
    neoxe_text::scan_system_fonts();
    let any = !neoxe_text::family_names().is_empty();
    if !any {
        eprintln!("skipped: no fonts");
    }
    any
}

/// Where each letter's middle is drawn, in page coordinates; a hidden letter has no place.
fn letters(s: &Session, id: NodeId) -> Vec<neoxe_geom::Point> {
    let l = neoxe_text::layout_cached(text(s, id), None, None);
    l.glyphs
        .iter()
        .map(|g| {
            assert!(g.warp.determinant().abs() > 0.5, "a letter is hidden");
            node(s, id).transform * (g.warp * neoxe_geom::Point::new(g.x + g.advance / 2.0, g.y))
        })
        .collect()
}

fn middle(n: &Node) -> neoxe_geom::Point {
    n.transform * neoxe_geom::Point::new(n.width / 2.0, n.height / 2.0)
}

#[test]
fn text_bends_up_and_down_and_straightens_in_place() {
    if !fonts() {
        return;
    }
    for align in ["left", "center", "right"] {
        for a in [-100.0, -60.0, -5.0, 3.0, 40.0, 100.0] {
            let mut s = Session::new();
            let t = label(&mut s, "Around the bend we go", json!({"textAlign": align}));
            let (was, size) = (middle(node(&s, t)), (node(&s, t).width, node(&s, t).height));
            ex(&mut s, "text.curve", json!({"ids": [t], "amount": a}));
            assert!((amount(text(&s, t)).unwrap() - a).abs() < 1.0, "{align} {a}: {:?}", amount(text(&s, t)));
            assert!((middle(node(&s, t)) - was).hypot() < 1e-6);
            let at = letters(&s, t);
            let (first, mid, last) = (at[0], at[at.len() / 2], at[at.len() - 1]);
            assert!((first.y - mid.y) * a > 0.0, "{align} {a}: the middle bows the way asked: {first:?} {mid:?}");
            assert!((first.y - last.y).abs() < 6.0, "{align} {a}: level ends: {first:?} {last:?}");
            // The letters' baselines are in the layer's box.
            let n = node(&s, t);
            for p in at {
                let p = n.transform.inverse() * p;
                assert!(p.x > -1.0 && p.y > -1.0 && p.x < n.width + 1.0 && p.y < n.height + 1.0, "{align} {a}: {p:?} in {} {}", n.width, n.height);
            }
            ex(&mut s, "text.curve", json!({"ids": [t], "amount": 0}));
            assert!(text(&s, t).path.is_none());
            assert!((middle(node(&s, t)) - was).hypot() < 1e-6);
            assert!((node(&s, t).width - size.0).abs() < 1e-6 && (node(&s, t).height - size.1).abs() < 1e-6);
        }
    }
}

#[test]
fn curved_text_keeps_its_curve_and_every_letter_as_it_changes() {
    if !fonts() {
        return;
    }
    let mut s = Session::new();
    let t = label(&mut s, "Short", json!({}));
    ex(&mut s, "text.curve", json!({"ids": [t], "amount": 50}));
    let grown = json!({"id": t, "characters": "Much longer words than there were before"});
    ex(&mut s, "node.set", grown);
    assert_eq!(letters(&s, t).len(), 40);
    assert!((amount(text(&s, t)).unwrap() - 50.0).abs() < 1.0);
    ex(&mut s, "node.set", json!({"id": t, "fontSize": 40}));
    letters(&s, t);
    assert!((amount(text(&s, t)).unwrap() - 50.0).abs() < 1.0);
    // Cleared, then typed again.
    ex(&mut s, "node.set", json!({"id": t, "characters": ""}));
    ex(&mut s, "node.set", json!({"id": t, "characters": "And once more with feeling, all of it"}));
    letters(&s, t);
    assert!((amount(text(&s, t)).unwrap() - 50.0).abs() < 1.0);
}

#[test]
fn a_path_people_drew_is_left_alone() {
    if !fonts() {
        return;
    }
    let mut s = Session::new();
    let t = label(&mut s, "Around", json!({}));
    let v = id_of(&ex(&mut s, "vector.create", json!({"path": "M0 0 C50 -50 150 -50 200 0", "x": 40, "y": 100}))["id"]).unwrap();
    ex(&mut s, "text.onPath", json!({"ids": [t, v], "start": 0.5}));
    let path = text(&s, t).path.clone();
    assert_eq!(amount(text(&s, t)), None);
    // Cleared and typed again too.
    for words in ["Around and around", "", "Again"] {
        ex(&mut s, "node.set", json!({"id": t, "characters": words}));
        assert_eq!(amount(text(&s, t)), None);
        assert_eq!(text(&s, t).path, path);
    }
    assert!(s.execute("text.curve", &json!({"ids": [t], "amount": 101})).is_err());
}

#[test]
fn a_curve_survives_a_fig_file() {
    if !fonts() {
        return;
    }
    let mut s = Session::new();
    let t = label(&mut s, "Saved and opened", json!({}));
    ex(&mut s, "text.curve", json!({"ids": [t], "amount": -40}));
    let dir = std::env::temp_dir().join(format!("neoxe-curve-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("curve.fig");
    ex(&mut s, "file.saveAs", json!({"path": path}));
    let mut o = Session::new();
    ex(&mut o, "file.open", json!({"path": path}));
    let _ = std::fs::remove_dir_all(&dir);
    let t = o.doc().unwrap().nodes().find(|n| n.kind.text().is_some()).unwrap().id;
    assert!((amount(text(&o, t)).unwrap() + 40.0).abs() < 1.0, "{:?}", amount(text(&o, t)));
    ex(&mut o, "node.set", json!({"id": t, "characters": "Saved, opened and typed on for a good while"}));
    letters(&o, t);
}
