//! Expand and Erase: what the engine hands the desktop app for NexaPhoto.

use base64::Engine as _;
use serde_json::json;

use crate::Session;

/// A 200 × 100 image placed at 100 × 50 on the page at (0, 0): two image pixels a page unit.
fn image(s: &mut Session) -> u64 {
    let png = neoxe_render::encode_png(&neoxe_render::Pixmap::new(200, 100).unwrap()).unwrap();
    let id = s.execute("image.place", &json!({"data": base64::engine::general_purpose::STANDARD.encode(png), "x": 0, "y": 0})).unwrap()["id"].as_u64().unwrap();
    s.execute("node.set", &json!({"id": id, "props": {"x": 0, "y": 0, "width": 100, "height": 50}})).unwrap();
    id
}

#[test]
fn erase_maps_the_shapes_over_the_picture_to_its_pixels() {
    let mut s = Session::new();
    let img = image(&mut s);
    let mark = s.execute("shape.ellipse", &json!({"x": 10, "y": 5, "width": 20, "height": 10})).unwrap()["id"].as_u64().unwrap();
    let r = s.execute("image.erase", &json!({"ids": [img, mark]})).unwrap();
    assert_eq!(r["id"], img);
    assert_eq!(r["area"], json!([20, 10, 40, 20]), "page units to image pixels");
    assert_eq!((r["ellipse"].as_bool(), r["markers"].clone()), (Some(true), json!([mark])));
    // A shape past the picture's edge is clipped to it; one beside it covers nothing.
    let edge = s.execute("shape.rectangle", &json!({"x": 90, "y": 40, "width": 30, "height": 30})).unwrap()["id"].as_u64().unwrap();
    assert_eq!(s.execute("image.erase", &json!({"ids": [img, edge]})).unwrap()["area"], json!([180, 80, 20, 20]));
    let away = s.execute("shape.rectangle", &json!({"x": 300, "y": 300, "width": 10, "height": 10})).unwrap()["id"].as_u64().unwrap();
    assert!(s.execute("image.erase", &json!({"ids": [img, away]})).is_err());
    assert!(s.execute("image.erase", &json!({"ids": [img]})).is_err(), "needs a shape over it");
}

#[test]
fn expand_takes_a_share_of_each_side() {
    let mut s = Session::new();
    let img = image(&mut s);
    assert_eq!(s.execute("image.expand", &json!({"ids": [img]})).unwrap()["by"], 0.25);
    assert_eq!(s.execute("image.expand", &json!({"ids": [img], "by": 5})).unwrap()["by"], 1.0);
    let rect = s.execute("shape.rectangle", &json!({"x": 0, "y": 0, "width": 10, "height": 10})).unwrap()["id"].as_u64().unwrap();
    assert!(s.execute("image.expand", &json!({"ids": [rect]})).is_err(), "only an image layer");
}
