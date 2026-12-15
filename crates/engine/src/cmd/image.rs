//! Image paints: adjustment presets, built in and saved in the file, and Crop image.

use neoxe_color::{ImageFilters, ImageScaleMode, Paint, PaintKind};
use neoxe_doc::{Document, ImagePreset, Node, NodeId};
use serde_json::{Value, json};

use super::{CommandSpec, ok};
use crate::params::{f64_of, get, req_index, req_string, req_targets, string, targets};
use crate::{EngineError, Result, Session, bad, spec};

mod vectorize;

pub fn specs() -> Vec<CommandSpec> {
    vec![
        spec!(
            "image.adjust",
            "Adjust image",
            "{ids?, target? (fill|stroke, default fill), index? (default every image paint), preset? (vivid|muted|warm|cool|blackAndWhite|fade|reset, or the name of a preset saved in the file), filters? ({exposure, contrast, saturation, temperature, tint, highlights, shadows}: each -1..1, applied over the preset)}  sets the adjustments of the layers' image paints; returns {changed}",
            true,
            adjust
        ),
        spec!(
            "image.replace",
            "Replace image",
            "{ids?, target? (fill|stroke, default fill), index? (default each layer's top image paint), data (base64) | path}  puts the image in the paint, keeping its fill mode, crop, position and adjustments; a paint at `index` that isn't an image becomes one, filling the layer; returns {image, width, height, changed}",
            true,
            replace
        ),
        spec!(
            "image.savePreset",
            "Save image preset",
            "{name, filters? (default the adjustments of the first image paint of `ids`/the selection), ids?, target?, index?}  saved in the file; a preset with the same name is replaced",
            true,
            save_preset
        ),
        spec!("image.deletePreset", "Delete image preset", "{name}", true, |s, p| {
            let name = req_string("image.deletePreset", p, "name")?;
            let doc = s.doc_mut()?;
            let before = doc.image_presets.len();
            doc.image_presets.retain(|x| x.name != name);
            if doc.image_presets.len() == before {
                return Err(bad("image.deletePreset", format!("no preset named `{name}`")));
            }
            ok()
        }),
        spec!(
            "image.crop",
            "Crop image",
            "{ids? (one layer), index? (an image fill; default its top visible one), picker? (true: open the fill in the colour picker, whose crop handles show on the canvas, instead of crop mode)} → {id, index}: the image fill switches to Crop, keeping the picture where it was, and the canvas enters crop mode on it",
            true,
            crop
        ),
        spec!(
            "image.vectorize",
            "Vectorize",
            "{ids?, colors? (1–32, default 8), detail? (0–1, default 0.5: more pixels traced, smaller specks kept, outlines closer to them), keepOriginal? (default false: the layer is replaced; true hides it under the result)} → {ids}: each layer's visible image fills, as they draw in its box, traced into a group of filled vector layers in its place, one per colour, the largest area at the bottom and each reaching under the ones above it; transparent areas get none. Layers without an image fill are refused",
            true,
            vectorize::vectorize
        ),
        spec!(
            "image.data",
            "Image data",
            "{image (the key a paint's `image` names) | ids? (one layer), target? (fill|stroke, default fill), index? (default its top image paint)} → {image, format (png|jpg|gif|webp|tiff|bmp), width, height, bytes, data (base64 of the file's original bytes)}  reads an image the document holds, never re-encoded",
            false,
            data
        ),
        spec!(
            "image.editInNexaPhoto",
            "Edit in NexaPhoto",
            "{ids? (one layer), target? (fill|stroke, default fill), index? (default its top image paint)} → {id, image}: the desktop app opens the image in NexaPhoto and puts each save made there back in this paint",
            false,
            |s, p| to_nexaphoto(s, p, "image.editInNexaPhoto")
        ),
        spec!(
            "image.removeBackground",
            "Remove background",
            "{ids? (one layer)} → {id, image}: the desktop app has NexaPhoto find the subject of the layer's top image paint and make the rest transparent, then puts the result in that paint (one undo step)",
            false,
            |s, p| to_nexaphoto(s, p, "image.removeBackground")
        ),
        spec!(
            "image.upscale",
            "Upscale image",
            "{ids? (one layer)} → {id, image}: the desktop app has NexaPhoto resample the layer's top image paint to twice its pixels, keeping detail, then puts the result in that paint (one undo step)",
            false,
            |s, p| to_nexaphoto(s, p, "image.upscale")
        ),
        spec!(
            "image.expand",
            "Expand image",
            "{ids? (one layer, its image in Fill or Fit), by? (each side, a share of the image: default 0.25, 0.05-1)} → {id, image, by}: the desktop app has NexaPhoto grow the picture past its edges with content-aware fill, and the layer grows with it so the picture stays put",
            false,
            expand
        ),
        spec!(
            "image.erase",
            "Erase from image",
            "{ids (an image layer and the rectangles or ellipses drawn over what to remove)} → {id, area: [x, y, width, height] (image pixels), ellipse, markers}: the desktop app has NexaPhoto fill the area with what surrounds it, then deletes the shapes",
            false,
            erase
        ),
        spec!("image.presets", "Image presets", "{} → {builtIn: [{id, label, filters}], saved: [{name, filters}]}", false, |s, _| {
            let built_in: Vec<Value> = ImageFilters::PRESETS.iter().map(|(id, label, f)| json!({"id": id, "label": label, "filters": f})).collect();
            Ok(json!({"builtIn": built_in, "saved": s.doc()?.image_presets}))
        }),
    ]
}

/// The longest name a saved preset may have.
const MAX_NAME: usize = 100;
/// The most presets a file keeps.
const MAX_PRESETS: usize = 500;

/// Whether `p` asks for strokes (`target: stroke`) rather than fills.
fn strokes(cmd: &str, p: &Value) -> Result<bool> {
    match string(p, "target").as_deref() {
        None | Some("fill") | Some("fills") => Ok(false),
        Some("stroke") | Some("strokes") => Ok(true),
        Some(_) => Err(bad(cmd, "target: fill|stroke")),
    }
}

/// The preset `name`: one saved in the file under that exact name, else a built-in one.
pub fn find_preset(doc: &Document, name: &str) -> Option<ImageFilters> {
    doc.image_presets.iter().find(|x| x.name == name).map(|x| x.filters).or_else(|| ImageFilters::preset(name))
}

/// `base` with the adjustments `v` names (an object of -1..1 numbers) set.
fn with_values(cmd: &str, base: ImageFilters, v: &Value) -> Result<ImageFilters> {
    let Value::Object(m) = v else { return Err(bad(cmd, "filters: an object of adjustments")) };
    let mut f = base;
    for (k, val) in m {
        let x = f64_of(val).ok_or_else(|| bad(cmd, format!("filters.{k}: a number")))? as f32;
        let slot = match k.as_str() {
            "exposure" => &mut f.exposure,
            "contrast" => &mut f.contrast,
            "saturation" => &mut f.saturation,
            "temperature" => &mut f.temperature,
            "tint" => &mut f.tint,
            "highlights" => &mut f.highlights,
            "shadows" => &mut f.shadows,
            _ => return Err(bad(cmd, format!("unknown adjustment `{k}`"))),
        };
        *slot = x;
    }
    Ok(f.sanitized())
}

fn adjust(s: &mut Session, p: &Value) -> Result<Value> {
    let cmd = "image.adjust";
    let ids = req_targets(cmd, s, p)?;
    let stroke = strokes(cmd, p)?;
    let index = match get(p, "index") {
        None | Some(Value::Null) => None,
        Some(_) => Some(req_index(cmd, p, "index")?),
    };
    let preset = match string(p, "preset") {
        Some(name) => Some(find_preset(s.doc()?, &name).ok_or_else(|| bad(cmd, format!("no preset named `{name}`")))?),
        None => None,
    };
    let values = get(p, "filters").filter(|v| !v.is_null());
    if preset.is_none() && values.is_none() {
        return Err(bad(cmd, "pass `preset` or `filters`"));
    }
    let has_target =
        |paints: &[Paint]| paints.iter().enumerate().any(|(i, paint)| index.is_none_or(|k| k == i) && matches!(paint.kind, PaintKind::Image(_)));
    let doc = s.doc_mut()?;
    let mut changed = 0;
    for id in ids {
        let n = doc.get(id)?;
        let character_fills = !stroke && crate::cmd::lists::has_character_fills(n);
        let has_image = if character_fills {
            crate::cmd::lists::character_fills(n).is_some_and(|fills| has_target(&fills))
        } else {
            has_target(if stroke { &n.strokes } else { &n.fills })
        };
        if !has_image {
            continue;
        }
        let n = doc.get_mut(id)?;
        // A text fill row edits the list all characters show.
        if character_fills {
            crate::cmd::lists::take_character_fills(n);
        }
        let list = if stroke { &mut n.strokes } else { &mut n.fills };
        let mut touched = false;
        for (i, paint) in list.iter_mut().enumerate() {
            let PaintKind::Image(img) = &mut paint.kind else { continue };
            if index.is_some_and(|k| k != i) {
                continue;
            }
            let base = preset.unwrap_or(img.filters);
            img.filters = match values {
                Some(v) => with_values(cmd, base, v)?,
                None => base,
            };
            touched = true;
            changed += 1;
        }
        if touched {
            // Like any paint edit, the layer leaves its paint style.
            if stroke {
                n.styles.stroke = None;
            } else {
                n.styles.fill = None;
            }
        }
    }
    if changed == 0 {
        return Err(bad(cmd, if index.is_some() { "no image paint at that index" } else { "the layers have no image paints" }));
    }
    Ok(json!({"changed": changed}))
}

fn replace(s: &mut Session, p: &Value) -> Result<Value> {
    let cmd = "image.replace";
    let ids = req_targets(cmd, s, p)?;
    let stroke = strokes(cmd, p)?;
    let index = match get(p, "index") {
        None | Some(Value::Null) => None,
        Some(_) => Some(req_index(cmd, p, "index")?),
    };
    let bytes = super::create::image_bytes(cmd, p)?;
    let doc = s.doc_mut()?;
    let (image, width, height) = crate::cmd::create::add_readable_image(doc, bytes).map_err(|e| bad(cmd, e))?;
    let changed = put_image(doc, &ids, stroke, index, &image)?;
    if changed == 0 {
        return Err(bad(cmd, if index.is_some() { "no paint at that index" } else { "the layers have no image paints" }));
    }
    Ok(json!({"image": image, "width": width, "height": height, "changed": changed}))
}

/// Puts `image` in each layer's paint at `index` (default its top image paint), keeping the
/// paint's fill mode, crop, position and adjustments; returns how many paints changed.
fn put_image(doc: &mut Document, ids: &[NodeId], stroke: bool, index: Option<usize>, image: &str) -> Result<usize> {
    let mut changed = 0;
    for &id in ids {
        let n = doc.get_mut(id)?;
        let list = if stroke { &mut n.strokes } else { &mut n.fills };
        let at = index.or_else(|| list.iter().rposition(|x| matches!(x.kind, PaintKind::Image(_))));
        let Some(paint) = at.and_then(|i| list.get_mut(i)) else { continue };
        match &mut paint.kind {
            PaintKind::Image(img) => img.image = image.to_string(),
            kind => *kind = Paint::image(image.to_string(), ImageScaleMode::Fill).kind,
        }
        // Like any paint edit, the layer leaves its paint style.
        if stroke {
            n.styles.stroke = None;
        } else {
            n.styles.fill = None;
        }
        changed += 1;
    }
    Ok(changed)
}

/// The image paint of layer `id` that NexaPhoto's area tools work on (its top image fill, in Fill
/// or Fit, unrotated), with the image's pixel size.
fn placed_image(s: &Session, cmd: &str, id: NodeId) -> Result<(neoxe_color::ImagePaint, f64, f64)> {
    let n = s.doc()?.get(id)?;
    let Some(PaintKind::Image(img)) = top_image_fill(n).and_then(|i| n.fills.get(i)).map(|f| &f.kind) else {
        return Err(bad(cmd, "pick a layer with an image fill"));
    };
    if !matches!(img.scale_mode, ImageScaleMode::Fill | ImageScaleMode::Fit) || img.rotation.rem_euclid(4) != 0 {
        return Err(bad(cmd, "works on an image in Fill or Fit, not cropped, tiled or turned"));
    }
    let file = crate::asset_handoff::image_file(s.doc()?, &img.image).map_err(|why| bad(cmd, why))?;
    Ok((img.clone(), file.data.width as f64, file.data.height as f64))
}

fn expand(s: &mut Session, p: &Value) -> Result<Value> {
    let cmd = "image.expand";
    let [id] = req_targets(cmd, s, p)?[..] else { return Err(bad(cmd, "select one layer")) };
    let (img, _, _) = placed_image(s, cmd, id)?;
    let by = get(p, "by").and_then(f64_of).unwrap_or(0.25).clamp(0.05, 1.0);
    s.request_ui(cmd, json!({"id": id, "image": img.image, "by": by}));
    Ok(json!({"id": id, "image": img.image, "by": by}))
}

fn erase(s: &mut Session, p: &Value) -> Result<Value> {
    let cmd = "image.erase";
    let ids = req_targets(cmd, s, p)?;
    let doc = s.doc()?;
    let has_image = |i: &NodeId| doc.node(*i).is_some_and(|n| top_image_fill(n).is_some());
    let images: Vec<NodeId> = ids.iter().copied().filter(has_image).collect();
    let markers: Vec<NodeId> = ids.iter().copied().filter(|i| !has_image(i)).collect();
    let (&[id], false) = (&images[..], markers.is_empty()) else {
        return Err(bad(cmd, "select one image layer and the shapes drawn over what to remove"));
    };
    let (img, iw, ih) = placed_image(s, cmd, id)?;
    let doc = s.doc()?;
    let n = doc.get(id)?;
    let area = erase_area(doc, id, &markers, &img, iw, ih, n.width, n.height).ok_or_else(|| bad(cmd, "the shapes don't cover any of the picture"))?;
    let ellipse = markers.len() == 1 && doc.node(markers[0]).is_some_and(|m| matches!(m.kind, neoxe_doc::NodeKind::Ellipse { .. }));
    let ids: Vec<u64> = markers.iter().map(|m| m.0).collect();
    s.request_ui(cmd, json!({"id": id, "area": area, "ellipse": ellipse, "markers": ids}));
    Ok(json!({"id": id, "area": area, "ellipse": ellipse, "markers": ids}))
}

/// The image pixels (x, y, width, height) under `markers` on image layer `id` (`w` × `h`), for an
/// image of `iw` × `ih` drawn as `img` places it.
#[allow(clippy::too_many_arguments)]
fn erase_area(doc: &Document, id: NodeId, markers: &[NodeId], img: &neoxe_color::ImagePaint, iw: f64, ih: f64, w: f64, h: f64) -> Option<[u32; 4]> {
    let to_local = doc.world_transform(id).inverse();
    let c = img.placement_crop(iw, ih, w, h);
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for m in markers {
        let b = doc.world_bounds(*m)?;
        for (x, y) in [(b.x0, b.y0), (b.x1, b.y0), (b.x0, b.y1), (b.x1, b.y1)] {
            let l = to_local * neoxe_geom::Point::new(x, y);
            let (u, v) = (l.x / w.max(1e-6), l.y / h.max(1e-6));
            let (px, py) = ((c[0] * u + c[2] * v + c[4]) * iw, (c[1] * u + c[3] * v + c[5]) * ih);
            (x0, y0, x1, y1) = (x0.min(px), y0.min(py), x1.max(px), y1.max(py));
        }
    }
    let (x0, y0, x1, y1) = (x0.max(0.0).floor(), y0.max(0.0).floor(), x1.min(iw).ceil(), y1.min(ih).ceil());
    (x1 > x0 && y1 > y0).then(|| [x0 as u32, y0 as u32, (x1 - x0) as u32, (y1 - y0) as u32])
}

/// Hand one layer's image paint to the desktop app for NexaPhoto (`cmd` names what to do there).
fn to_nexaphoto(s: &mut Session, p: &Value, cmd: &str) -> Result<Value> {
    let [id] = req_targets(cmd, s, p)?[..] else { return Err(bad(cmd, "select one layer")) };
    let image = data_key(s, &json!({"ids": [id], "target": get(p, "target"), "index": get(p, "index")}))?;
    s.request_ui(cmd, json!({"id": id, "image": image}));
    Ok(json!({"id": id, "image": image}))
}

pub(crate) fn data_key(s: &Session, p: &Value) -> Result<String> {
    let cmd = "image.data";
    Ok(match string(p, "image") {
        Some(key) => key,
        None => {
            let [id] = req_targets(cmd, s, p)?[..] else { return Err(bad(cmd, "pass `image`, or one layer")) };
            let n = s.doc()?.get(id)?;
            // A text's fills are its characters' when they all share one list (the Fill section's rows).
            let fills;
            let list = if strokes(cmd, p)? {
                &n.strokes
            } else {
                fills = crate::cmd::lists::character_fills(n).ok_or_else(|| bad(cmd, "the characters have different fills"))?;
                &fills
            };
            let at = match get(p, "index") {
                None | Some(Value::Null) => list.iter().rposition(|x| matches!(x.kind, PaintKind::Image(_))),
                Some(_) => Some(req_index(cmd, p, "index")?),
            };
            match at.and_then(|i| list.get(i)).map(|x| &x.kind) {
                Some(PaintKind::Image(img)) => img.image.clone(),
                _ => return Err(bad(cmd, "no image paint there")),
            }
        }
    })
}

/// `image.data`'s reply for image `key` of `bytes` encoded bytes, with `data` its base64.
pub(crate) fn data_reply(key: &str, format: &str, image: &neoxe_doc::ImageData, bytes: usize, data: String) -> Value {
    json!({"image": key, "format": format, "width": image.width, "height": image.height, "bytes": bytes, "data": data})
}

fn data(s: &mut Session, p: &Value) -> Result<Value> {
    let key = data_key(s, p)?;
    let file = crate::asset_handoff::image_file(s.doc()?, &key).map_err(|why| bad("image.data", why))?;
    use base64::Engine as _;
    let data = base64::engine::general_purpose::STANDARD.encode(file.bytes.as_slice());
    Ok(data_reply(&key, file.ext, file.data, file.bytes.len(), data))
}

/// The index of a layer's top visible image fill among the fills it shows (fills paint bottom to
/// top): a text's characters' shared list, so none while they are coloured differently.
pub fn top_image_fill(n: &Node) -> Option<usize> {
    crate::cmd::lists::character_fills(n)?.iter().rposition(|f| f.visible && matches!(f.kind, PaintKind::Image(_)))
}

fn crop(s: &mut Session, p: &Value) -> Result<Value> {
    let cmd = "image.crop";
    let ids = req_targets(cmd, s, p)?;
    // A selection with nothing to crop is refused as unavailable, not as bad input.
    let refuse = |why: &str| EngineError::Disabled(cmd.into(), why.into());
    let [id] = ids[..] else { return Err(refuse("select one layer to crop its image")) };
    let doc = s.doc()?;
    let n = doc.get(id)?;
    // A text's fills are its characters' (the Design panel's rows): the crop edits that list, and
    // characters coloured differently have no row to crop ("Click + to replace mixed content").
    let shown =
        crate::cmd::lists::character_fills(n).ok_or_else(|| refuse("the characters have different fills, so there is no one fill to crop"))?;
    let index = match get(p, "index") {
        None | Some(Value::Null) => top_image_fill(n).ok_or_else(|| refuse("the layer has no image fill to crop"))?,
        Some(_) => req_index(cmd, p, "index")?,
    };
    let mut paint = shown.get(index).cloned().ok_or_else(|| bad(cmd, "no fill at that index"))?;
    let PaintKind::Image(img) = &mut paint.kind else { return Err(bad(cmd, "that fill is not an image")) };
    // An image already in Crop mode only enters crop mode: no edit, no undo step.
    if img.scale_mode != ImageScaleMode::Crop {
        let data = doc.images.get(&img.image).ok_or_else(|| bad(cmd, "the image's data is missing"))?;
        img.crop = Some(img.placement_crop(f64::from(data.width), f64::from(data.height), n.width, n.height));
        img.scale_mode = ImageScaleMode::Crop;
        let n = s.doc_mut()?.get_mut(id)?;
        // The characters' shared list becomes the layer's, so the crop shows on every one of them.
        crate::cmd::lists::take_character_fills(n);
        if let Some(f) = n.fills.get_mut(index) {
            *f = paint;
        }
        // Like any paint edit, the layer leaves its paint style.
        n.styles.fill = None;
    }
    if s.ds()?.vector_edit.is_some() {
        crate::vectoredit::end(s)?;
    }
    let picker = get(p, "picker").and_then(Value::as_bool).unwrap_or(false);
    s.request_ui(cmd, if picker { json!({"id": id, "index": index, "picker": true}) } else { json!({"id": id, "index": index}) });
    Ok(json!({"id": id, "index": index}))
}

fn save_preset(s: &mut Session, p: &Value) -> Result<Value> {
    let cmd = "image.savePreset";
    let name: String = req_string(cmd, p, "name")?.trim().chars().filter(|c| !c.is_control()).take(MAX_NAME).collect();
    if name.is_empty() {
        return Err(bad(cmd, "`name` is empty"));
    }
    let filters = match get(p, "filters").filter(|v| !v.is_null()) {
        Some(v) => with_values(cmd, ImageFilters::NONE, v)?,
        None => {
            let stroke = strokes(cmd, p)?;
            let index = match get(p, "index") {
                None | Some(Value::Null) => None,
                Some(_) => Some(req_index(cmd, p, "index")?),
            };
            let doc = s.doc()?;
            targets(s, p)
                .iter()
                .filter_map(|id| doc.node(*id))
                .flat_map(|n| if stroke { n.strokes.iter() } else { n.fills.iter() }.enumerate())
                .find_map(|(i, x)| match &x.kind {
                    PaintKind::Image(img) if index.is_none_or(|k| k == i) => Some(img.filters),
                    _ => None,
                })
                .ok_or_else(|| bad(cmd, "pass `filters`, or select a layer with an image paint"))?
        }
    };
    let doc = s.doc_mut()?;
    let preset = ImagePreset { name: name.clone(), filters };
    match doc.image_presets.iter().position(|x| x.name == name) {
        Some(i) => {
            if let Some(x) = doc.image_presets.get_mut(i) {
                *x = preset;
            }
        }
        None if doc.image_presets.len() >= MAX_PRESETS => return Err(bad(cmd, format!("a file keeps at most {MAX_PRESETS} presets"))),
        None => doc.image_presets.push(preset),
    }
    Ok(json!({"name": name, "filters": filters}))
}
