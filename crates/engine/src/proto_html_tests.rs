//! Prototype as one HTML file (#2886): `file.exportPrototypeHtml` makes a page whose screens are
//! the frames, whose interactions play in a small player, and says what it left out.

use base64::Engine as _;
use serde_json::{Value, json};

use crate::Session;
use crate::components::tests::{ex, idv};

fn html_of(r: &Value) -> String {
    String::from_utf8(base64::engine::general_purpose::STANDARD.decode(r["data"].as_str().unwrap()).unwrap()).unwrap()
}

/// The `<section>` of screen `i`.
fn screen(html: &str, i: usize) -> &str {
    let at = html.find(&format!("<section class=\"s\" id=\"s{i}\"")).unwrap();
    &html[at..at + html[at..].find("</section>").unwrap()]
}

#[test]
fn clicks_become_links_between_screens_and_the_rest_is_reported() {
    let mut s = Session::new();
    let a = idv(&ex(&mut s, "frame.create", json!({"x": 0, "y": 0, "width": 100, "height": 200, "name": "Home"})));
    let b = idv(&ex(&mut s, "frame.create", json!({"x": 200, "y": 0, "width": 100, "height": 200, "name": "Details"})));
    let go = idv(&ex(&mut s, "shape.rectangle", json!({"x": 10, "y": 10, "width": 20, "height": 20, "parent": a, "name": "Go <on>"})));
    let back = idv(&ex(&mut s, "shape.rectangle", json!({"x": 10, "y": 10, "width": 20, "height": 20, "parent": b})));
    let bad = idv(&ex(&mut s, "shape.rectangle", json!({"x": 10, "y": 50, "width": 20, "height": 20, "parent": b})));
    ex(
        &mut s,
        "proto.interaction.add",
        json!({"id": go, "actions": [{"type": "navigate", "dest": b}, {"type": "openUrl", "url": "https://example.com"}]}),
    );
    ex(&mut s, "proto.interaction.add", json!({"id": back, "action": {"type": "back"}}));
    ex(&mut s, "proto.interaction.add", json!({"id": bad, "action": {"type": "openUrl", "url": "javascript:alert(1)"}}));
    ex(&mut s, "proto.interaction.add", json!({"id": a, "trigger": {"type": "onHover"}, "action": {"type": "navigate", "dest": b}}));
    ex(&mut s, "proto.flow.add", json!({"start": b}));

    let r = ex(&mut s, "file.exportPrototypeHtml", json!({}));
    assert_eq!(r["frames"], 2);
    let html = html_of(&r);
    let (home, details) = (screen(&html, 0), screen(&html, 1));
    assert!(home.contains("data-do=\"go:1:0\""), "the click navigates to the other screen");
    assert!(home.contains("Go &lt;on&gt;") && !html.contains("<on>"), "layer names are escaped");
    assert!(details.contains("data-do=\"back\"") && html.contains("history.state.d>0"), "back only goes back to a screen the prototype showed");
    assert!(!html.contains("javascript:alert"), "only web links leave the prototype");
    assert!(html.contains("data-start=\"1\""), "the flow's start shows first");
    assert!(home.contains("src=\"data:image/"), "the screen's image is inside the file");
    let warnings = r["warnings"].to_string();
    assert!(warnings.contains("hover") && warnings.contains("http") && warnings.contains("after its first"), "{warnings}");
}

#[test]
fn a_page_without_frames_is_refused() {
    let mut s = Session::new();
    ex(&mut s, "file.new", json!({}));
    assert!(s.execute("file.exportPrototypeHtml", &json!({})).is_err());
    let r = idv(&ex(&mut s, "shape.rectangle", json!({"x": 0, "y": 0, "width": 10, "height": 10})));
    assert!(s.execute("file.exportPrototypeHtml", &json!({"page": r})).is_err(), "not a page");
}

#[test]
fn zero_size_frames_are_not_screens() {
    let mut s = Session::new();
    let a = idv(&ex(&mut s, "frame.create", json!({"x": 0, "y": 0, "width": 100, "height": 200})));
    let empty = idv(&ex(&mut s, "frame.create", json!({"x": 200, "y": 0, "width": 0, "height": 200})));
    ex(&mut s, "proto.interaction.add", json!({"id": a, "dest": empty}));
    ex(&mut s, "proto.flow.add", json!({"start": empty}));

    let r = ex(&mut s, "file.exportPrototypeHtml", json!({}));
    assert_eq!(r["frames"], 1);
    let html = html_of(&r);
    assert!(html.contains("data-start=\"0\""), "a screen with an image shows first");
    assert!(!html.contains("go:1"), "no link to a screen that isn't there");
    assert!(r["warnings"].to_string().contains("hidden frames"), "the dropped link is reported");

    ex(&mut s, "edit.delete", json!({"ids": [a]}));
    assert!(s.execute("file.exportPrototypeHtml", &json!({})).is_err(), "only zero-size frames: nothing to show");
}

#[test]
fn hidden_sections_hide_their_frames_and_unplayed_link_details_are_reported() {
    let mut s = Session::new();
    let a = idv(&ex(&mut s, "frame.create", json!({"x": 0, "y": 0, "width": 100, "height": 100})));
    let b = idv(&ex(&mut s, "frame.create", json!({"x": 1000, "y": 0, "width": 100, "height": 100})));
    let c = idv(&ex(&mut s, "frame.create", json!({"x": 2000, "y": 0, "width": 100, "height": 100})));
    let shown = idv(&ex(&mut s, "node.create", json!({"type": "section", "x": 900, "y": -100, "width": 400, "height": 400})));
    let hidden = idv(&ex(&mut s, "node.create", json!({"type": "section", "x": 1900, "y": -100, "width": 400, "height": 400})));
    ex(&mut s, "node.reparent", json!({"ids": [b], "parent": shown}));
    ex(&mut s, "node.reparent", json!({"ids": [c], "parent": hidden}));
    ex(&mut s, "node.set", json!({"ids": [hidden], "visible": false}));
    let go = idv(&ex(&mut s, "shape.rectangle", json!({"x": 0, "y": 0, "width": 20, "height": 20, "parent": a})));
    let later = idv(&ex(&mut s, "shape.rectangle", json!({"x": 50, "y": 50, "width": 20, "height": 20, "parent": a})));
    ex(
        &mut s,
        "proto.interaction.add",
        json!({"id": go, "actions": [{"type": "navigate", "dest": shown}, {"type": "openUrl", "url": "https://example.com"}]}),
    );
    ex(
        &mut s,
        "proto.interaction.add",
        json!({"id": later, "trigger": {"type": "mouseDown"}, "delayMs": 500, "action": {"type": "navigate", "dest": b}}),
    );
    ex(&mut s, "proto.flow.add", json!({"start": c}));

    let r = ex(&mut s, "file.exportPrototypeHtml", json!({}));
    assert_eq!(r["frames"], 2, "the frame in the hidden section is not a screen");
    let html = html_of(&r);
    assert!(html.contains("data-start=\"0\""), "a flow starting in a hidden section falls back to the first screen");
    assert!(screen(&html, 0).contains("data-do=\"go:1:0\""), "the section link opens its frame");
    let warnings = r["warnings"].to_string();
    for w in ["after its first", "delays", "section"] {
        assert!(warnings.contains(w), "{w}: {warnings}");
    }
}

#[test]
fn scrolling_inside_a_screen_is_reported() {
    let mut s = Session::new();
    let a = idv(&ex(&mut s, "frame.create", json!({"x": 0, "y": 0, "width": 100, "height": 100})));
    let inner = idv(&ex(&mut s, "frame.create", json!({"x": 0, "y": 0, "width": 50, "height": 50, "parent": a})));
    ex(&mut s, "node.set", json!({"ids": [a], "props": {"overflow": "vertical"}}));
    assert!(!ex(&mut s, "file.exportPrototypeHtml", json!({}))["warnings"].to_string().contains("scrolling"), "the screen itself scrolls as a page");
    ex(&mut s, "node.set", json!({"ids": [inner], "props": {"overflow": "vertical"}}));
    assert!(ex(&mut s, "file.exportPrototypeHtml", json!({}))["warnings"].to_string().contains("scrolling"));
}

/// A tall screen is cut into image tiles and scrolls as a page; scroll-to links go to the layer's
/// place; an interactive component plays each variant it can reach, clicks and timers included;
/// a component set is not a screen.
#[test]
fn tall_screens_scroll_and_interactive_components_play() {
    let mut s = Session::new();
    let page = idv(&ex(&mut s, "frame.create", json!({"x": 0, "y": 0, "width": 400, "height": 6000, "name": "Long"})));
    let target = idv(&ex(&mut s, "shape.rectangle", json!({"x": 0, "y": 3000, "width": 50, "height": 50, "parent": page})));
    let jump = idv(&ex(&mut s, "shape.rectangle", json!({"x": 0, "y": 10, "width": 50, "height": 50, "parent": page, "name": "Jump"})));
    ex(&mut s, "proto.interaction.add", json!({"id": jump, "action": {"type": "scrollTo", "dest": target}}));

    let a = idv(&ex(&mut s, "frame.create", json!({"x": 600, "y": 0, "width": 80, "height": 40, "name": "State=A"})));
    let b = idv(&ex(&mut s, "frame.create", json!({"x": 700, "y": 0, "width": 80, "height": 40, "name": "State=B"})));
    ex(&mut s, "node.set", json!({"ids": [b], "props": {"fill": "#E8572A"}}));
    ex(&mut s, "component.create", json!({"ids": [a]}));
    ex(&mut s, "component.create", json!({"ids": [b]}));
    let set = ex(&mut s, "component.combineVariants", json!({"ids": [a, b]}));
    let set = set["id"].as_u64().or_else(|| set["set"].as_u64()).expect("the set");
    ex(&mut s, "proto.interaction.add", json!({"id": a, "action": {"type": "changeTo", "dest": b}, "transition": {"type": "dissolve"}, "durationMs": 300}));
    ex(&mut s, "proto.interaction.add", json!({"id": b, "trigger": {"type": "afterDelay", "ms": 1500}, "action": {"type": "changeTo", "dest": a}}));
    ex(&mut s, "instance.create", json!({"component": a, "parent": page, "x": 100, "y": 100}));

    let r = ex(&mut s, "file.exportPrototypeHtml", json!({}));
    assert_eq!(r["frames"], 1, "the component set is not a screen: {set}");
    let html = html_of(&r);
    let long = screen(&html, 0);
    let tiles = long.split("<div class=\"c\"").next().unwrap().matches("<img").count();
    assert!(tiles >= 2, "a tall screen is cut into tiles: {tiles}");
    assert!(long.contains("data-do=\"scroll:0.50000:"), "the scroll link goes halfway down: {}", &long[long.find("Jump").map_or(0, |i| i.saturating_sub(120))..][..200]);
    assert_eq!(long.matches("<div class=\"c\"").count(), 1, "one interactive component");
    assert_eq!(long.matches("<div class=\"st").count(), 2, "its two variants");
    assert!(long.contains("data-do=\"state:0:1:300\""), "a click changes it to B with a 300 ms dissolve");
    assert!(long.contains("data-after=\"1500\" data-do=\"state:0:0:0\""), "B changes back to A by itself");
    assert_eq!(r["warnings"], json!([]), "everything played");
}
