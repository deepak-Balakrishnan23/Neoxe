//! Animation out of NeoXe: the page's timeline rendered frame by frame (GIF, MP4, WebM, animated
//! SVG, Lottie) and as code for developers (CSS keyframes, React with Motion, JSON).
//!
//! Every frame is the document evaluated at its time (`neoxe_doc::anim::motion::evaluate`), so
//! springs, clips, 3D tilt and shader effects come out exactly as the canvas plays them.

use super::CommandSpec;
use super::file::{drawn_layers, export_area, export_ids, write};
use crate::params::{boolean, num, string};
use crate::{EngineError, Result, Session, bad, spec};
use base64::Engine as _;
use neoxe_doc::anim::motion::{self, EvaluatedNode, TimelineSettings};
use neoxe_doc::{Document, ExportSetting, Node, NodeId};
use serde_json::{Value, json};
use std::fmt::Write as _;

pub(crate) fn specs() -> Vec<CommandSpec> {
    const OUT: &str = "{ids? (default selection, else the page's frames), path? (else base64 `data`), scale? (default 1), fps? (default the timeline's), loop? (default true)} → {format, frames, width, height, path | data}: renders the page's timeline frame by frame (every animated property, springs, 3D tilt and shader effects included)";
    vec![
        spec!("motion.exportGif", "Export animation as GIF", OUT, false, |s, p| export(s, p, Format::Gif)),
        spec!("motion.exportMp4", "Export animation as MP4", OUT, false, |s, p| export(s, p, Format::Mp4)),
        spec!("motion.exportWebm", "Export animation as WebM", OUT, false, |s, p| export(s, p, Format::Webm)),
        spec!("motion.exportSvg", "Export animation as SVG", OUT, false, |s, p| export(s, p, Format::Svg)),
        spec!("motion.exportLottie", "Export animation as Lottie", OUT, false, |s, p| export(s, p, Format::Lottie)),
        spec!(
            "motion.copyCss",
            "Copy animation as CSS",
            "{ids? (default selection, else the page)} → {code}: an @keyframes rule and class per animated layer (translate is relative to the layer's place in the layout)",
            false,
            |s, p| code(s, p, Code::Css)
        ),
        spec!(
            "motion.copyReact",
            "Copy animation as React",
            "{ids?} → {code}: one Motion (motion/react) props object per animated layer: <motion.div {...card} />",
            false,
            |s, p| code(s, p, Code::React)
        ),
        spec!("motion.copyJson", "Copy animation as JSON", "{ids?} → {code}: the timeline and each animated layer's keyframes and clips", false, |s, p| {
            code(s, p, Code::Json)
        }),
    ]
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Format {
    Gif,
    Mp4,
    Webm,
    Svg,
    Lottie,
}

impl Format {
    fn ext(self) -> &'static str {
        match self {
            Format::Gif => "gif",
            Format::Mp4 => "mp4",
            Format::Webm => "webm",
            Format::Svg => "svg",
            Format::Lottie => "json",
        }
    }

    fn cmd(self) -> &'static str {
        match self {
            Format::Gif => "motion.exportGif",
            Format::Mp4 => "motion.exportMp4",
            Format::Webm => "motion.exportWebm",
            Format::Svg => "motion.exportSvg",
            Format::Lottie => "motion.exportLottie",
        }
    }

    /// Highest frame rate worth writing: GIF delays are whole centiseconds (browsers slow anything
    /// under 2), and SVG and Lottie hold one picture per frame.
    fn max_fps(self) -> u32 {
        match self {
            Format::Gif => 50,
            Format::Svg | Format::Lottie => 30,
            Format::Mp4 | Format::Webm => 60,
        }
    }
}

/// Most frames one export renders (a minute at 60 fps).
const MAX_FRAMES: u32 = 3600;

/// What an export covers: the layers drawn, the page area, the page whose timeline plays.
struct Shot {
    drawn: Vec<NodeId>,
    area: neoxe_geom::Rect,
    page: NodeId,
    timeline: TimelineSettings,
}

fn shot(cmd: &str, s: &Session, p: &Value) -> Result<Shot> {
    let doc = s.doc()?;
    let ids = export_ids(s, p)?;
    let setting = ExportSetting::default();
    let area = export_area(doc, &ids, &setting).ok_or_else(|| bad(cmd, "nothing to export"))?;
    let page = ids.first().and_then(|i| doc.page_of(*i)).ok_or_else(|| bad(cmd, "the layers are on no page"))?;
    let timeline = doc.timelines.get(&page).copied().unwrap_or_default();
    Ok(Shot { drawn: drawn_layers(doc, &ids, &setting), area, page, timeline })
}

/// Frame times (ms) of the whole timeline at `fps`, the last one at its end.
fn times(timeline: &TimelineSettings, fps: u32) -> Vec<f64> {
    let d = timeline.duration_ms as f64;
    let n = ((d * fps as f64 / 1000.0).round() as u32).clamp(1, MAX_FRAMES);
    (0..n).map(|i| d * i as f64 / n as f64).collect()
}

fn export(s: &mut Session, p: &Value, format: Format) -> Result<Value> {
    let cmd = format.cmd();
    let shot = shot(cmd, s, p)?;
    let doc = s.doc()?;
    let fps = num(p, "fps").map_or(shot.timeline.fps, |f| f.max(1.0) as u32).clamp(1, format.max_fps());
    let scale = num(p, "scale").unwrap_or(1.0).clamp(0.05, 8.0);
    let looping = boolean(p, "loop").unwrap_or(true);
    let times = times(&shot.timeline, fps);
    let render = |t: f64| -> Result<neoxe_render::Pixmap> {
        let doc = motion::evaluate(doc, shot.page, t);
        neoxe_render::render_area(&doc, &shot.drawn, shot.area, scale).ok_or_else(|| bad(cmd, "the animation is too large to render (16384 px a side at most)"))
    };
    let first = render(0.0)?;
    let (w, h) = (first.width(), first.height());
    let bytes = match format {
        Format::Gif => gif(&times, fps, looping, &render)?,
        Format::Mp4 | Format::Webm => video(cmd, format, &times, fps, w, h, &render)?,
        Format::Svg => svg(cmd, doc, &shot, &times, scale, looping)?,
        Format::Lottie => match vector_lottie(doc, &shot, &times, fps, scale, w, h) {
            Some(v) => serde_json::to_vec(&v).map_err(|e| EngineError::Other(e.to_string()))?,
            None => lottie(&times, fps, w, h, &doc.name, &render)?,
        },
    };
    let mut out = json!({"format": format.ext(), "frames": times.len(), "fps": fps, "width": w, "height": h});
    if format == Format::Lottie {
        out["vector"] = json!(vector_lottie_fits(doc, &shot));
    }
    match string(p, "path") {
        Some(path) => {
            write(&path, &bytes)?;
            out["path"] = json!(path);
            out["bytes"] = json!(bytes.len());
        }
        None => out["data"] = json!(base64::engine::general_purpose::STANDARD.encode(&bytes)),
    }
    Ok(out)
}

fn gif(times: &[f64], fps: u32, looping: bool, render: &dyn Fn(f64) -> Result<neoxe_render::Pixmap>) -> Result<Vec<u8>> {
    use craft_gif::write::{AnimationWriter, Disposal, Options, RgbaFrame};
    let err = |e: craft_gif::write::Error| EngineError::Other(e.to_string());
    let mut writer: Option<AnimationWriter<Vec<u8>>> = None;
    // Frame i ends at round((i+1)·100/fps) cs: the delays add up to the timeline's length.
    let mut shown = 0u64;
    for (i, &t) in times.iter().enumerate() {
        let pix = render(t)?;
        let w = writer.get_or_insert_with(|| {
            AnimationWriter::new(Vec::new(), pix.width(), pix.height(), Options { loop_forever: looping, disposal: Disposal::Background, speed: 10 })
                .expect("the first frame's size was checked when it rendered")
        });
        let end = ((i as u64 + 1) * 100 + fps as u64 / 2) / fps as u64;
        let delay = (end - shown).max(2) as u16;
        shown = end;
        w.write_frame(RgbaFrame { pixels: &neoxe_render::to_rgba8(&pix), delay_cs: delay }).map_err(err)?;
    }
    writer.ok_or_else(|| EngineError::Other("no frames".into()))?.finish().map_err(err)
}

/// MP4 (H.264, over white: it has no transparency) or WebM (VP9 with transparency), through ffmpeg.
#[cfg(not(target_arch = "wasm32"))]
fn video(
    cmd: &str,
    format: Format,
    times: &[f64],
    fps: u32,
    w: u32,
    h: u32,
    render: &dyn Fn(f64) -> Result<neoxe_render::Pixmap>,
) -> Result<Vec<u8>> {
    use std::io::Write as _;
    use std::process::{Command, Stdio};
    let exe = ffmpeg().ok_or_else(|| bad(cmd, "video export needs ffmpeg: install it (brew install ffmpeg) or set NEOXE_FFMPEG"))?;
    let out = std::env::temp_dir().join(format!("neoxe-motion-{}-{}.{}", std::process::id(), times.len(), format.ext()));
    let codec: &[&str] = match format {
        Format::Mp4 => &["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18", "-movflags", "+faststart"],
        _ => &["-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "30"],
    };
    let mut child = Command::new(exe)
        .args(["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", &format!("{w}x{h}"), "-r", &fps.to_string(), "-i", "-"])
        // H.264 and VP9 need even sides.
        .args(["-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2:color=white@0"])
        .args(codec)
        .arg(&out)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| bad(cmd, format!("ffmpeg didn't start: {e}")))?;
    let mut stdin = child.stdin.take().expect("piped");
    let mut fed = Ok(());
    for &t in times {
        let mut rgba = neoxe_render::to_rgba8(&render(t)?);
        if format == Format::Mp4 {
            over_white(&mut rgba);
        }
        if let Err(e) = stdin.write_all(&rgba) {
            fed = Err(e);
            break;
        }
    }
    drop(stdin);
    let done = child.wait_with_output().map_err(|e| bad(cmd, format!("ffmpeg: {e}")))?;
    let result = if done.status.success() && fed.is_ok() {
        std::fs::read(&out).map_err(|e| bad(cmd, format!("ffmpeg's file: {e}")))
    } else {
        let why = String::from_utf8_lossy(&done.stderr);
        Err(bad(cmd, format!("ffmpeg failed: {}", why.lines().last().unwrap_or("no message"))))
    };
    let _ = std::fs::remove_file(&out);
    result
}

#[cfg(target_arch = "wasm32")]
fn video(cmd: &str, _: Format, _: &[f64], _: u32, _: u32, _: u32, _: &dyn Fn(f64) -> Result<neoxe_render::Pixmap>) -> Result<Vec<u8>> {
    Err(bad(cmd, "video export needs the desktop app"))
}

/// ffmpeg: `NEOXE_FFMPEG`, else Homebrew's or the system's (an app opened from Finder has no shell PATH).
#[cfg(not(target_arch = "wasm32"))]
fn ffmpeg() -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    let path = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).map(|d| d.join("ffmpeg")).collect::<Vec<_>>()).unwrap_or_default();
    std::env::var_os("NEOXE_FFMPEG")
        .map(PathBuf::from)
        .into_iter()
        .chain(["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"].map(PathBuf::from))
        .chain(path)
        .find(|p| p.is_file())
}

fn over_white(rgba: &mut [u8]) {
    for px in rgba.chunks_exact_mut(4) {
        let a = px[3] as u32;
        for c in &mut px[..3] {
            *c = ((*c as u32 * a + 255 * (255 - a) + 127) / 255) as u8;
        }
        px[3] = 255;
    }
}

/// Runs of equal frames as (first, past the last, the frame): a still stretch is stored once.
fn runs<T: PartialEq>(frames: impl IntoIterator<Item = Result<T>>) -> Result<Vec<(usize, usize, T)>> {
    let mut out: Vec<(usize, usize, T)> = Vec::new();
    for (i, f) in frames.into_iter().enumerate() {
        let f = f?;
        match out.last_mut() {
            Some((_, end, last)) if *last == f => *end = i + 1,
            _ => out.push((i, i + 1, f)),
        }
    }
    Ok(out)
}

/// An SVG holding the vector picture of every frame, each shown in its turn (SMIL), so every
/// property plays exactly; ids are made unique per frame.
/// shortcut: one picture per frame (file grows with length); per-layer CSS animation would be smaller.
fn svg(cmd: &str, doc: &Document, shot: &Shot, times: &[f64], scale: f64, looping: bool) -> Result<Vec<u8>> {
    let opts = neoxe_svg::SvgOptions { bounds: Some(shot.area), ..Default::default() };
    let frames = runs(times.iter().map(|&t| {
        let d = motion::evaluate(doc, shot.page, t);
        neoxe_svg::try_export_svg(&d, &shot.drawn, &opts).map_err(|e| bad(cmd, e.to_string()))
    }))?;
    let Some((_, _, first)) = frames.first() else { return Err(bad(cmd, "nothing to export")) };
    let open_end = first.find("<svg").and_then(|i| first[i..].find('>').map(|j| i + j + 1)).ok_or_else(|| bad(cmd, "the SVG writer gave no <svg>"))?;
    let open = &first[first.find("<svg").unwrap_or(0)..open_end];
    let open = if scale == 1.0 { open.to_string() } else { scaled_open(open, scale) };
    let n = times.len() as f64;
    let dur = shot.timeline.duration_ms as f64 / 1000.0;
    let repeat = if looping { "indefinite" } else { "1" };
    let mut out = format!("{open}\n");
    for (k, (a, b, frame)) in frames.iter().enumerate() {
        let body = frame.get(frame.find("<svg").and_then(|i| frame[i..].find('>').map(|j| i + j + 1)).unwrap_or(0)..frame.rfind("</svg>").unwrap_or(frame.len())).unwrap_or("");
        let prefix = format!("f{k}-");
        let body = body.replace("id=\"", &format!("id=\"{prefix}")).replace("url(#", &format!("url(#{prefix}")).replace("href=\"#", &format!("href=\"#{prefix}"));
        let (s, e) = (*a as f64 / n, *b as f64 / n);
        let (values, key_times) = match (*a == 0, *b == times.len()) {
            (true, true) => ("inline".to_string(), "0".to_string()),
            (true, false) => ("inline;none".into(), format!("0;{e:.5}")),
            (false, true) => ("none;inline".into(), format!("0;{s:.5}")),
            (false, false) => ("none;inline;none".into(), format!("0;{s:.5};{e:.5}")),
        };
        let _ = writeln!(
            out,
            "<g display=\"none\"><animate attributeName=\"display\" calcMode=\"discrete\" values=\"{values}\" keyTimes=\"{key_times}\" dur=\"{dur:.4}s\" repeatCount=\"{repeat}\" fill=\"freeze\"/>{body}</g>"
        );
    }
    out.push_str("</svg>\n");
    Ok(out.into_bytes())
}

/// The `<svg>` tag with its width and height times `scale` (the viewBox keeps page units).
fn scaled_open(open: &str, scale: f64) -> String {
    let mut out = open.to_string();
    for attr in ["width=\"", "height=\""] {
        if let Some(i) = out.find(&format!(" {attr}")).map(|i| i + 1 + attr.len())
            && let Some(len) = out[i..].find('"')
            && let Ok(v) = out[i..i + len].trim_end_matches("px").parse::<f64>()
        {
            out.replace_range(i..i + len, &format!("{}", (v * scale * 100.0).round() / 100.0));
        }
    }
    out
}

/// A Lottie (Bodymovin JSON) with one image layer per run of equal frames, so it plays every
/// property exactly in any Lottie player.
/// shortcut: frames are embedded PNGs, not vector shape layers; larger files than hand-built Lottie.
fn lottie(times: &[f64], fps: u32, w: u32, h: u32, name: &str, render: &dyn Fn(f64) -> Result<neoxe_render::Pixmap>) -> Result<Vec<u8>> {
    let frames = runs(times.iter().map(|&t| render(t).and_then(|p| neoxe_render::encode_png(&p).map_err(EngineError::Other))))?;
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    let assets: Vec<Value> =
        frames.iter().enumerate().map(|(k, (_, _, png))| json!({"id": format!("f{k}"), "w": w, "h": h, "u": "", "p": format!("data:image/png;base64,{}", b64(png)), "e": 1})).collect();
    let still = |v: Value| json!({"a": 0, "k": v});
    let layers: Vec<Value> = frames
        .iter()
        .enumerate()
        .map(|(k, (a, b, _))| {
            json!({
                "ddd": 0, "ind": k + 1, "ty": 2, "nm": format!("Frame {}", a + 1), "refId": format!("f{k}"), "sr": 1,
                "ks": {"o": still(json!(100)), "r": still(json!(0)), "p": still(json!([0, 0, 0])), "a": still(json!([0, 0, 0])), "s": still(json!([100, 100, 100]))},
                "ao": 0, "ip": a, "op": b, "st": 0, "bm": 0
            })
        })
        .collect();
    let doc = json!({"v": "5.7.4", "fr": fps, "ip": 0, "op": times.len(), "w": w, "h": h, "nm": name, "ddd": 0, "assets": assets, "layers": layers});
    serde_json::to_vec(&doc).map_err(|e| EngineError::Other(e.to_string()))
}

/// The layers a vector Lottie draws, bottom to top: every visible layer under the export, when each
/// is a rectangle, a whole ellipse, a frame or a group, with at most one solid fill and one solid
/// stroke and no effects. `None` when any isn't (the frame-by-frame Lottie stands in).
fn vector_layers(doc: &Document, shot: &Shot) -> Option<Vec<NodeId>> {
    let mut out = Vec::new();
    for root in &shot.drawn {
        for id in doc.subtree(*root) {
            let n = doc.node(id)?;
            if !n.visible || doc.ancestors(id).iter().any(|a| doc.node(*a).is_some_and(|a| !a.visible)) {
                continue;
            }
            let solid_one = |ps: &[neoxe_color::Paint]| {
                let shown: Vec<_> = ps.iter().filter(|p| p.visible).collect();
                shown.len() <= 1 && shown.iter().all(|p| matches!(p.kind, neoxe_color::PaintKind::Solid { .. }))
            };
            let shape = match &n.kind {
                neoxe_doc::NodeKind::Rectangle => true,
                neoxe_doc::NodeKind::Ellipse { sweep, inner, .. } => *inner == 0.0 && *sweep >= std::f64::consts::TAU - 1e-9,
                k if k.is_frame_like() => true,
                neoxe_doc::NodeKind::Group => false,
                _ => return None,
            };
            if n.effects.iter().any(|e| e.visible) || !solid_one(&n.fills) || !solid_one(&n.strokes) {
                return None;
            }
            if shape {
                out.push(id);
            }
        }
    }
    Some(out)
}

fn vector_lottie_fits(doc: &Document, shot: &Shot) -> bool {
    vector_layers(doc, shot).is_some_and(|l| !l.is_empty())
}

/// What one shape layer looks like in one frame, in the Lottie's pixels.
#[derive(Clone)]
struct Pose {
    position: [f64; 2],
    rotation: f64,
    scale: [f64; 2],
    opacity: f64,
    size: [f64; 2],
    radius: f64,
    fill: Option<[f64; 4]>,
    stroke: Option<([f64; 4], f64)>,
}

fn solid(ps: &[neoxe_color::Paint]) -> Option<[f64; 4]> {
    ps.iter().filter(|p| p.visible).find_map(|p| match p.kind {
        neoxe_color::PaintKind::Solid { color: c } => Some([c.r as f64, c.g as f64, c.b as f64, c.a as f64 * p.opacity as f64]),
        _ => None,
    })
}

fn pose(doc: &Document, id: NodeId, origin: (f64, f64), scale: f64) -> Option<Pose> {
    let n = doc.node(id)?;
    let c = doc.world_transform(id).as_coeffs();
    let (cx, cy) = (c[0] * n.width / 2.0 + c[2] * n.height / 2.0 + c[4], c[1] * n.width / 2.0 + c[3] * n.height / 2.0 + c[5]);
    let sx = c[0].hypot(c[1]);
    let sy = if sx > 1e-12 { (c[0] * c[3] - c[1] * c[2]) / sx } else { c[2].hypot(c[3]) };
    let opacity = doc.ancestors(id).iter().filter_map(|a| doc.node(*a)).fold(n.opacity as f64, |o, a| o * a.opacity as f64);
    Some(Pose {
        position: [(cx - origin.0) * scale, (cy - origin.1) * scale],
        rotation: c[1].atan2(c[0]).to_degrees(),
        scale: [sx * 100.0, sy * 100.0],
        opacity: opacity * 100.0,
        size: [n.width * scale, n.height * scale],
        radius: if matches!(n.kind, neoxe_doc::NodeKind::Ellipse { .. }) { 0.0 } else { n.corners.radii[0] * scale },
        fill: solid(&n.fills),
        stroke: solid(&n.strokes).filter(|_| n.stroke.weight > 0.0).map(|c| (c, n.stroke.weight * scale)),
    })
}

/// A Lottie property from its value in every frame: still when it never changes, else keyframes
/// at the frames a straight line between neighbours can't stand in for (linear in between).
fn lottie_prop(values: &[Vec<f64>], tol: f64, scalar: bool) -> Value {
    let pack = |v: &Vec<f64>| if scalar { json!(v[0]) } else { json!(v) };
    let same = |a: &Vec<f64>, b: &Vec<f64>| a.iter().zip(b).all(|(x, y)| (x - y).abs() <= tol);
    if values.iter().all(|v| same(v, &values[0])) {
        return json!({"a": 0, "k": pack(&values[0])});
    }
    let fits = |a: usize, b: usize| {
        (a + 1..b).all(|k| {
            let f = (k - a) as f64 / (b - a) as f64;
            values[k].iter().zip(&values[a]).zip(&values[b]).all(|((v, x), y)| (v - (x + (y - x) * f)).abs() <= tol)
        })
    };
    let mut keep = vec![0];
    let mut a = 0;
    for b in 2..values.len() {
        if !fits(a, b) {
            a = b - 1;
            keep.push(a);
        }
    }
    keep.push(values.len() - 1);
    let keys: Vec<Value> = keep
        .iter()
        .map(|&i| json!({"t": i, "s": values[i], "i": {"x": [1], "y": [1]}, "o": {"x": [0], "y": [0]}}))
        .collect();
    json!({"a": 1, "k": keys})
}

/// A vector Lottie: one shape layer per rectangle, ellipse and frame, every property keyed where it
/// moves. `None` when a layer isn't one of those (see [`vector_layers`]).
/// shortcut: shear (part of 3D tilt) and frame clipping inside the export are left out.
fn vector_lottie(doc: &Document, shot: &Shot, times: &[f64], fps: u32, scale: f64, w: u32, h: u32) -> Option<Value> {
    let ids = vector_layers(doc, shot).filter(|l| !l.is_empty())?;
    let origin = (shot.area.x0, shot.area.y0);
    let frames: Vec<Vec<Pose>> = times
        .iter()
        .map(|&t| {
            let d = motion::evaluate(doc, shot.page, t);
            ids.iter().map(|id| pose(&d, *id, origin, scale)).collect::<Option<Vec<_>>>()
        })
        .collect::<Option<_>>()?;
    let col = |f: &dyn Fn(&Pose) -> Vec<f64>, i: usize| frames.iter().map(|poses| f(&poses[i])).collect::<Vec<_>>();
    let mut layers = Vec::new();
    for (i, id) in ids.iter().enumerate() {
        let n = doc.node(*id)?;
        let first = &frames[0][i];
        let size = lottie_prop(&col(&|p| p.size.to_vec(), i), 0.25, false);
        let geometry = if matches!(n.kind, neoxe_doc::NodeKind::Ellipse { .. }) {
            json!({"ty": "el", "p": {"a": 0, "k": [0, 0]}, "s": size, "nm": "Ellipse"})
        } else {
            json!({"ty": "rc", "p": {"a": 0, "k": [0, 0]}, "s": size, "r": lottie_prop(&col(&|p| vec![p.radius], i), 0.25, true), "nm": "Rectangle"})
        };
        let mut items = vec![geometry];
        if first.stroke.is_some() {
            items.push(json!({
                "ty": "st",
                "c": lottie_prop(&col(&|p| p.stroke.map_or(vec![0.0; 3], |(c, _)| c[..3].to_vec()), i), 0.004, false),
                "o": lottie_prop(&col(&|p| vec![p.stroke.map_or(0.0, |(c, _)| c[3] * 100.0)], i), 0.5, true),
                "w": lottie_prop(&col(&|p| vec![p.stroke.map_or(0.0, |(_, w)| w)], i), 0.1, true),
                "lc": 2, "lj": 2, "nm": "Stroke"
            }));
        }
        if first.fill.is_some() {
            items.push(json!({
                "ty": "fl",
                "c": lottie_prop(&col(&|p| p.fill.map_or(vec![0.0; 3], |c| c[..3].to_vec()), i), 0.004, false),
                "o": lottie_prop(&col(&|p| vec![p.fill.map_or(0.0, |c| c[3] * 100.0)], i), 0.5, true),
                "r": 1, "nm": "Fill"
            }));
        }
        items.push(json!({"ty": "tr", "p": {"a": 0, "k": [0, 0]}, "a": {"a": 0, "k": [0, 0]}, "s": {"a": 0, "k": [100, 100]}, "r": {"a": 0, "k": 0}, "o": {"a": 0, "k": 100}}));
        layers.push(json!({
            "ddd": 0, "ind": i + 1, "ty": 4, "nm": n.name, "sr": 1, "ao": 0, "ip": 0, "op": times.len(), "st": 0, "bm": 0,
            "ks": {
                "o": lottie_prop(&col(&|p| vec![p.opacity], i), 0.5, true),
                "r": lottie_prop(&col(&|p| vec![p.rotation], i), 0.25, true),
                "p": lottie_prop(&col(&|p| p.position.to_vec(), i), 0.25, false),
                "a": {"a": 0, "k": [0, 0]},
                "s": lottie_prop(&col(&|p| p.scale.to_vec(), i), 0.25, false)
            },
            "shapes": [{"ty": "gr", "it": items, "nm": n.name}]
        }));
    }
    // Lottie lists the top layer first.
    layers.reverse();
    for (k, l) in layers.iter_mut().enumerate() {
        l["ind"] = json!(k + 1);
    }
    Some(json!({"v": "5.7.4", "fr": fps, "ip": 0, "op": times.len(), "w": w, "h": h, "nm": doc.name, "ddd": 0, "assets": [], "layers": layers}))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Code {
    Css,
    React,
    Json,
}

/// One animated number (or colour) a CSS or Motion property reads, sampled over the timeline.
struct Channel {
    /// CSS property and the Motion key.
    css: &'static str,
    react: &'static str,
    values: Vec<Sample>,
}

#[derive(Clone, PartialEq)]
enum Sample {
    Num(f64, &'static str),
    Color(neoxe_color::Color),
    /// Shadows: several values at once; a stop wherever it changes.
    Text(String),
}

impl Sample {
    fn css(&self) -> String {
        match self {
            Sample::Num(v, unit) => format!("{}{unit}", round(*v)),
            Sample::Color(c) => c.to_css_hex(),
            Sample::Text(t) => t.clone(),
        }
    }

    fn react(&self) -> String {
        match self {
            Sample::Num(v, "") => round(*v),
            Sample::Num(v, unit) if *unit == "px" => round(*v),
            Sample::Num(v, unit) => format!("\"{}{unit}\"", round(*v)),
            Sample::Color(_) | Sample::Text(_) => format!("\"{}\"", self.css()),
        }
    }

    /// The numbers a straight line between stops interpolates, and how far off one may be.
    fn nums(&self) -> Option<(Vec<f64>, f64)> {
        match self {
            Sample::Num(v, "px" | "deg") => Some((vec![*v], 0.5)),
            Sample::Num(v, _) => Some((vec![*v], 0.005)),
            Sample::Color(c) => Some((vec![c.r as f64, c.g as f64, c.b as f64, c.a as f64], 0.01)),
            Sample::Text(_) => None,
        }
    }
}

fn round(v: f64) -> String {
    let r = (v * 1000.0).round() / 1000.0;
    if r == 0.0 { "0".into() } else { format!("{r}") }
}

fn code(s: &mut Session, p: &Value, kind: Code) -> Result<Value> {
    let cmd = match kind {
        Code::Css => "motion.copyCss",
        Code::React => "motion.copyReact",
        Code::Json => "motion.copyJson",
    };
    let doc = s.doc()?;
    let ids = export_ids(s, p)?;
    let page = ids.first().and_then(|i| doc.page_of(*i)).ok_or_else(|| bad(cmd, "the layers are on no page"))?;
    let timeline = doc.timelines.get(&page).copied().unwrap_or_default();
    let animated: Vec<NodeId> = motion::animated_nodes(doc, page).into_iter().filter(|a| ids.iter().any(|i| i == a || doc.is_ancestor(*i, *a))).collect();
    if animated.is_empty() {
        return Err(EngineError::Disabled(cmd.into(), "nothing here is animated".into()));
    }
    let code = match kind {
        Code::Json => {
            let layers: Vec<Value> = animated
                .iter()
                .filter_map(|id| doc.node(*id).map(|n| json!({"id": id.0, "name": n.name, "motion": n.motion})))
                .collect();
            serde_json::to_string_pretty(&json!({"durationMs": timeline.duration_ms, "fps": timeline.fps, "loop": timeline.looping, "layers": layers}))
                .map_err(|e| EngineError::Other(e.to_string()))?
        }
        Code::Css | Code::React => {
            let mut used: Vec<String> = Vec::new();
            let mut out = String::new();
            if kind == Code::React {
                out.push_str("// npm install motion\nimport { motion } from \"motion/react\";\n\n");
            }
            for id in &animated {
                let Some(node) = doc.node(*id) else { continue };
                let name = unique(&mut used, &ident(&node.name, kind == Code::React));
                let (stops, channels) = sample(node, &timeline);
                match kind {
                    Code::Css => css_block(&mut out, &name, &node.name, &timeline, &stops, &channels),
                    _ => react_block(&mut out, &name, &node.name, &timeline, &stops, &channels),
                }
            }
            out
        }
    };
    Ok(json!({"code": code, "layers": animated.len()}))
}

/// The layer's animated values every 1/60 s over the timeline, then only the stops a straight line
/// between neighbours can't stand in for (eases and springs keep their shape; linear runs collapse).
fn sample(node: &Node, timeline: &TimelineSettings) -> (Vec<f64>, Vec<Channel>) {
    let n = ((timeline.duration_ms as f64 / (1000.0 / 60.0)).ceil() as usize).clamp(1, MAX_FRAMES as usize);
    let times: Vec<f64> = (0..=n).map(|i| timeline.duration_ms as f64 * i as f64 / n as f64).collect();
    let evs: Vec<EvaluatedNode> = times.iter().map(|t| motion::evaluate_node(node, *t)).collect();
    let base_pos = motion::base_position(node);
    let base_rot = motion::base_rotation_deg(node);
    let any = |f: &dyn Fn(&EvaluatedNode) -> bool| evs.iter().any(f);
    let mut channels: Vec<Channel> = Vec::new();
    let mut add = |css: &'static str, react: &'static str, f: &dyn Fn(&EvaluatedNode) -> Sample| {
        channels.push(Channel { css, react, values: evs.iter().map(f).collect() });
    };
    let px = |v: f64| Sample::Num(v, "px");
    let deg = |v: f64| Sample::Num(v, "deg");
    if any(&|e| e.position.is_some()) {
        add("--x", "x", &|e| px(e.position.map_or(0.0, |p| p.x - base_pos.x)));
        add("--y", "y", &|e| px(e.position.map_or(0.0, |p| p.y - base_pos.y)));
    }
    // NeoXe turns counter-clockwise for positive degrees; CSS clockwise.
    if any(&|e| e.rotation.is_some()) {
        add("--rotate", "rotate", &|e| deg(-(e.rotation.unwrap_or(base_rot) - base_rot)));
    }
    if any(&|e| e.scale.is_some()) {
        add("--scale-x", "scaleX", &|e| Sample::Num(e.scale.map_or(1.0, |s| s.x), ""));
        add("--scale-y", "scaleY", &|e| Sample::Num(e.scale.map_or(1.0, |s| s.y), ""));
    }
    if any(&|e| e.rotate_x.is_some()) {
        add("--rotate-x", "rotateX", &|e| deg(e.rotate_x.unwrap_or(0.0)));
    }
    if any(&|e| e.rotate_y.is_some()) {
        add("--rotate-y", "rotateY", &|e| deg(e.rotate_y.unwrap_or(0.0)));
    }
    if any(&|e| e.opacity.is_some()) {
        add("opacity", "opacity", &|e| Sample::Num(e.opacity.unwrap_or(node.opacity as f64), ""));
    }
    if any(&|e| e.width.is_some()) {
        add("width", "width", &|e| px(e.width.unwrap_or(node.width)));
    }
    if any(&|e| e.height.is_some()) {
        add("height", "height", &|e| px(e.height.unwrap_or(node.height)));
    }
    if any(&|e| e.corner_radius.is_some()) {
        add("border-radius", "borderRadius", &|e| px(e.corner_radius.unwrap_or(node.corners.radii[0])));
    }
    let base = |prop| motion::base_value(node, prop);
    let color = |c: Option<neoxe_color::Color>, prop| {
        Sample::Color(
            c.or_else(|| if let Some(motion::AnimValue::Color(c)) = base(prop) { Some(c) } else { None }).unwrap_or(neoxe_color::Color::new(0.0, 0.0, 0.0, 0.0)),
        )
    };
    if any(&|e| e.fill_color.is_some()) {
        add("background-color", "backgroundColor", &|e| color(e.fill_color, motion::AnimProperty::FillColor));
    }
    if any(&|e| e.stroke_color.is_some()) {
        add("border-color", "borderColor", &|e| color(e.stroke_color, motion::AnimProperty::StrokeColor));
    }
    if any(&|e| e.stroke_weight.is_some()) {
        add("border-width", "borderWidth", &|e| px(e.stroke_weight.unwrap_or(node.stroke.weight)));
    }
    let scalar = |prop| if let Some(motion::AnimValue::Scalar(v)) = base(prop) { v } else { 0.0 };
    if any(&|e| e.shadow_x.is_some() || e.shadow_y.is_some() || e.shadow_blur.is_some() || e.shadow_color.is_some()) {
        add("box-shadow", "boxShadow", &|e| {
            let x = e.shadow_x.unwrap_or_else(|| scalar(motion::AnimProperty::ShadowX));
            let y = e.shadow_y.unwrap_or_else(|| scalar(motion::AnimProperty::ShadowY));
            let b = e.shadow_blur.unwrap_or_else(|| scalar(motion::AnimProperty::ShadowBlur));
            let c = color(e.shadow_color, motion::AnimProperty::ShadowColor).css();
            Sample::Text(format!("{}px {}px {}px {c}", round(x), round(y), round(b)))
        });
    }
    if any(&|e| e.blur_radius.is_some()) {
        add("filter", "filter", &|e| Sample::Text(format!("blur({}px)", round(e.blur_radius.unwrap_or(0.0)))));
    }
    let keep = simplify(&channels);
    let stops: Vec<f64> = keep.iter().map(|&i| times[i] / timeline.duration_ms.max(1) as f64).collect();
    for c in &mut channels {
        c.values = keep.iter().map(|&i| c.values[i].clone()).collect();
    }
    (stops, channels)
}

/// Indices of the samples to keep: the ends, and each one the line from the last kept sample to a
/// later one would miss by more than a tolerance (half a pixel or degree, a 200th of a scale).
fn simplify(channels: &[Channel]) -> Vec<usize> {
    let len = channels.first().map_or(0, |c| c.values.len());
    if len <= 2 {
        return (0..len).collect();
    }
    let fits = |a: usize, b: usize| {
        channels.iter().all(|c| {
            (a + 1..b).all(|k| match (c.values[a].nums(), c.values[b].nums(), c.values[k].nums()) {
                (Some((va, _)), Some((vb, _)), Some((vk, tol))) => {
                    let f = (k - a) as f64 / (b - a) as f64;
                    va.iter().zip(&vb).zip(&vk).all(|((x, y), z)| (z - (x + (y - x) * f)).abs() <= tol)
                }
                _ => c.values[k] == c.values[a] && c.values[k] == c.values[b],
            })
        })
    };
    let mut keep = vec![0];
    let mut a = 0;
    for b in 2..len {
        if !fits(a, b) {
            a = b - 1;
            keep.push(a);
        }
    }
    keep.push(len - 1);
    keep
}

fn transform_parts(channels: &[Channel], at: usize) -> Option<String> {
    let get = |k: &str| channels.iter().find(|c| c.css == k).map(|c| c.values[at].css());
    let mut parts = Vec::new();
    if let (Some(x), Some(y)) = (get("--x"), get("--y")) {
        parts.push(format!("translate({x}, {y})"));
    }
    if let Some(r) = get("--rotate") {
        parts.push(format!("rotate({r})"));
    }
    if let Some(r) = get("--rotate-x") {
        parts.push(format!("rotateX({r})"));
    }
    if let Some(r) = get("--rotate-y") {
        parts.push(format!("rotateY({r})"));
    }
    if let (Some(x), Some(y)) = (get("--scale-x"), get("--scale-y")) {
        parts.push(format!("scale({x}, {y})"));
    }
    (!parts.is_empty()).then(|| parts.join(" "))
}

fn css_block(out: &mut String, class: &str, layer: &str, timeline: &TimelineSettings, stops: &[f64], channels: &[Channel]) {
    let repeat = if timeline.looping { "infinite" } else { "1" };
    let tilt = channels.iter().any(|c| c.css.starts_with("--rotate-"));
    let _ = writeln!(out, "/* {layer} */\n.{class} {{\n  animation: {class} {}ms linear {repeat} both;\n  transform-origin: center;", timeline.duration_ms);
    if tilt {
        out.push_str("  /* 3D: give the parent `perspective: 800px` for depth. */\n  backface-visibility: visible;\n");
    }
    let _ = writeln!(out, "}}\n@keyframes {class} {{");
    for (i, stop) in stops.iter().enumerate() {
        let mut decl = Vec::new();
        if let Some(t) = transform_parts(channels, i) {
            decl.push(format!("transform: {t}"));
        }
        for c in channels.iter().filter(|c| !c.css.starts_with("--")) {
            decl.push(format!("{}: {}", c.css, c.values[i].css()));
        }
        let _ = writeln!(out, "  {}% {{ {}; }}", round(stop * 100.0), decl.join("; "));
    }
    out.push_str("}\n\n");
}

fn react_block(out: &mut String, name: &str, layer: &str, timeline: &TimelineSettings, stops: &[f64], channels: &[Channel]) {
    let _ = writeln!(out, "// {layer}: <motion.div {{...{name}}} />\nexport const {name} = {{\n  animate: {{");
    for c in channels {
        let values: Vec<String> = c.values.iter().map(Sample::react).collect();
        let _ = writeln!(out, "    {}: [{}],", c.react, values.join(", "));
    }
    let times: Vec<String> = stops.iter().map(|s| round(*s)).collect();
    let repeat = if timeline.looping { ", repeat: Infinity" } else { "" };
    let _ = writeln!(out, "  }},\n  transition: {{ duration: {}, ease: \"linear\", times: [{}]{repeat} }},\n}};\n", round(timeline.duration_ms as f64 / 1000.0), times.join(", "));
}

/// A CSS class name (kebab-case) or a JS name (camelCase) from a layer name.
fn ident(name: &str, camel: bool) -> String {
    let words: Vec<String> = name.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_ascii_lowercase).collect();
    let mut s = if camel {
        words.iter().enumerate().map(|(i, w)| if i == 0 { w.clone() } else { w[..1].to_ascii_uppercase() + &w[1..] }).collect::<String>()
    } else {
        words.join("-")
    };
    if s.is_empty() || s.starts_with(|c: char| c.is_ascii_digit()) {
        s.insert_str(0, if camel { "layer" } else { "layer-" });
    }
    s
}

fn unique(used: &mut Vec<String>, name: &str) -> String {
    let mut out = name.to_string();
    let mut n = 2;
    while used.contains(&out) {
        out = format!("{name}{n}");
        n += 1;
    }
    used.push(out.clone());
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use neoxe_doc::NodeKind;
    use neoxe_doc::anim::motion::{AnimProperty, AnimValue};

    fn session() -> (Session, NodeId) {
        let mut s = Session::new();
        let doc = s.doc_mut().unwrap();
        let page = doc.first_page().unwrap();
        let frame = doc.create(page, NodeKind::Frame, "Frame", 0.0, 0.0, 120.0, 80.0).unwrap();
        let card = doc.create(frame, NodeKind::Rectangle, "Hero card", 10.0, 10.0, 40.0, 30.0).unwrap();
        let n = doc.node_mut(card).unwrap();
        n.fills = vec![neoxe_color::Paint::solid(neoxe_color::Color::new(1.0, 0.3, 0.1, 1.0))];
        let tr = n.motion.ensure_track(AnimProperty::Position);
        tr.set_key(0, AnimValue::Vec2(neoxe_geom::Vec2::new(10.0, 10.0)), None);
        tr.set_key(1000, AnimValue::Vec2(neoxe_geom::Vec2::new(70.0, 10.0)), None);
        n.motion.ensure_track(AnimProperty::RotateY).set_key(1000, AnimValue::Scalar(180.0), None);
        let page = doc.page_of(card).unwrap();
        doc.timelines.insert(page, TimelineSettings { duration_ms: 1000, fps: 20, looping: true });
        s.execute("select.set", &json!({"ids": [frame.0]})).unwrap();
        (s, frame)
    }

    fn data(r: &Value) -> Vec<u8> {
        base64::engine::general_purpose::STANDARD.decode(r["data"].as_str().unwrap()).unwrap()
    }

    #[test]
    fn a_gif_has_a_frame_per_step_and_loops() {
        let (mut s, _) = session();
        let r = s.execute("motion.exportGif", &json!({})).unwrap();
        assert_eq!((r["frames"].as_u64(), r["width"].as_u64(), r["height"].as_u64()), (Some(20), Some(120), Some(80)));
        let gif = data(&r);
        assert!(gif.starts_with(b"GIF89a"));
        assert!(craft_gif::scan(&gif, 100).is_some_and(|i| i.frames.len() == 20 && i.total_delay_cs() == 100), "20 frames over one second");
    }

    #[test]
    fn svg_and_lottie_hold_every_changing_frame() {
        let (mut s, _) = session();
        let svg = String::from_utf8(data(&s.execute("motion.exportSvg", &json!({})).unwrap())).unwrap();
        assert!(svg.starts_with("<svg") && svg.trim_end().ends_with("</svg>"));
        assert_eq!(svg.matches("<animate ").count(), 20, "the card moves every frame");
        assert!(svg.contains("repeatCount=\"indefinite\""));
        // Shapes only: vector layers, the card's position keyed from 0 to 60 px right of its start.
        let r = s.execute("motion.exportLottie", &json!({"fps": 10})).unwrap();
        assert_eq!(r["vector"], true);
        let lottie: Value = serde_json::from_slice(&data(&r)).unwrap();
        assert_eq!((lottie["fr"].as_u64(), lottie["op"].as_u64(), lottie["w"].as_u64()), (Some(10), Some(10), Some(120)));
        let layers = lottie["layers"].as_array().unwrap();
        assert_eq!(layers.len(), 2, "the frame and the card");
        let card = &layers[0];
        assert_eq!((card["ty"].as_u64(), card["nm"].as_str()), (Some(4), Some("Hero card")), "the top layer first");
        let keys = card["ks"]["p"]["k"].as_array().unwrap();
        assert_eq!(card["ks"]["p"]["a"], 1);
        assert_eq!(keys.first().unwrap()["s"], json!([30.0, 25.0]));
        assert!((keys.last().unwrap()["s"][0].as_f64().unwrap() - 84.0).abs() < 0.5, "at the last frame (0.9 s): {keys:?}");
        assert_eq!(layers[1]["ks"]["p"]["a"], 0, "the frame stays still");
        assert_eq!(card["shapes"][0]["it"][1]["ty"], "fl");
        // A layer that isn't a plain shape (a line here) makes it frame by frame.
        let frame = s.selection()[0];
        let doc = s.doc_mut().unwrap();
        doc.create(frame, NodeKind::Line, "Rule", 2.0, 2.0, 20.0, 0.0).unwrap();
        let r = s.execute("motion.exportLottie", &json!({"fps": 10})).unwrap();
        assert_eq!(r["vector"], false);
        let lottie: Value = serde_json::from_slice(&data(&r)).unwrap();
        assert!(lottie["assets"][0]["p"].as_str().unwrap().starts_with("data:image/png;base64,"));
    }

    #[test]
    fn css_and_react_describe_the_motion() {
        let (mut s, _) = session();
        let css = s.execute("motion.copyCss", &json!({})).unwrap()["code"].as_str().unwrap().to_string();
        assert!(css.contains(".hero-card {") && css.contains("@keyframes hero-card"), "{css}");
        assert!(css.contains("0% { transform: translate(0px, 0px)") && css.contains("100% { transform: translate(60px, 0px)"), "{css}");
        assert!(css.contains("rotateY(180deg)") && css.contains("infinite"), "{css}");
        let react = s.execute("motion.copyReact", &json!({})).unwrap()["code"].as_str().unwrap().to_string();
        assert!(react.contains("export const heroCard = {") && react.contains("x: [0,") && react.contains("repeat: Infinity"), "{react}");
        let json: Value = serde_json::from_str(s.execute("motion.copyJson", &json!({})).unwrap()["code"].as_str().unwrap()).unwrap();
        assert_eq!(json["layers"][0]["name"], "Hero card");
    }

    #[test]
    fn video_goes_through_ffmpeg_where_it_is_installed() {
        if ffmpeg().is_none() {
            return;
        }
        let (mut s, _) = session();
        let mp4 = data(&s.execute("motion.exportMp4", &json!({})).unwrap());
        assert_eq!(&mp4[4..8], b"ftyp", "an MP4");
        let webm = data(&s.execute("motion.exportWebm", &json!({})).unwrap());
        assert!(webm.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]), "a WebM (Matroska)");
    }

    #[test]
    fn a_straight_line_needs_two_stops() {
        let line = Channel { css: "--x", react: "x", values: (0..=60).map(|i| Sample::Num(i as f64, "px")).collect() };
        assert_eq!(simplify(&[line]), vec![0, 60]);
        let ease = Channel { css: "--x", react: "x", values: (0..=60).map(|i| Sample::Num(((i as f64) / 60.0).powi(3) * 100.0, "px")).collect() };
        let kept = simplify(&[ease]);
        assert!(kept.len() > 3 && kept.len() < 40, "{kept:?}");
    }

    #[test]
    fn nothing_animated_is_refused() {
        let mut s = Session::new();
        s.execute("shape.rectangle", &json!({"x": 0, "y": 0, "width": 10, "height": 10})).unwrap();
        assert!(s.execute("motion.copyCss", &json!({})).is_err());
    }

    #[test]
    fn layer_names_become_class_and_js_names() {
        assert_eq!(ident("Hero card / 2", false), "hero-card-2");
        assert_eq!(ident("Hero card / 2", true), "heroCard2");
        assert_eq!(ident("1st", false), "layer-1st");
        let mut used = vec![];
        assert_eq!((unique(&mut used, "a"), unique(&mut used, "a")), ("a".into(), "a2".into()));
    }
}
