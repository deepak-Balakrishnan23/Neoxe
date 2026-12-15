//! Edit in NexaPhoto: a layer's image goes to NexaPhoto as a file of its own, and each save made
//! there comes back into the layer's image paint (`image.replace`, one undo step per save).
//!
//! Remove background and Upscale run NexaPhoto's own tools without a window (`nexaphoto-cli run`)
//! on a thread of their own, and put the result back the same way.

use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, TryRecvError, channel};
use std::time::{Duration, Instant, SystemTime};

use base64::Engine as _;
use neoxe_doc::NodeId;
use serde_json::json;

use crate::FigApp;
use crate::i18n::{tr, trf};

/// How often the files are looked at while any are out for editing.
const EVERY: Duration = Duration::from_millis(700);

/// One image out for editing.
struct Edit {
    path: PathBuf,
    /// The tab (`DocState::uid`) and the layer it came from.
    doc: u64,
    id: NodeId,
    /// The file's time when it last went into the layer (or was written for NexaPhoto).
    applied: Option<SystemTime>,
    /// Its time at the last look: a save is taken once the time holds for one look, so a file
    /// NexaPhoto is still writing isn't read half done.
    seen: Option<SystemTime>,
}

/// An image NexaPhoto's tools are working on, and where its result goes.
struct Job {
    doc: u64,
    id: NodeId,
    tool: Tool,
    result: Receiver<Result<Vec<u8>, String>>,
}

/// The images out for editing in NexaPhoto, and those its tools are working on.
#[derive(Default)]
pub struct Edits {
    list: Vec<Edit>,
    jobs: Vec<Job>,
    next: Option<Instant>,
}

/// What NexaPhoto's tools do to an image.
#[derive(Clone, Debug, PartialEq)]
pub enum Tool {
    /// Select Subject with edge refinement; the background becomes transparent.
    RemoveBackground,
    /// Twice the pixels, resampled to keep detail.
    Upscale,
    /// The picture grown past each edge by this share of it, filled from what's there; the layer
    /// grows with it.
    Expand(f64),
    /// The image pixels (x, y, width, height; an ellipse in them when set) filled from around them,
    /// and the shapes marking them deleted.
    Erase { area: [u32; 4], ellipse: bool, markers: Vec<u64> },
}

/// NexaPhoto's command-line tool: `NEXAPHOTO_CLI`, else inside NexaPhoto.app, else where the
/// other Nexa command-line tools are installed (~/.local/bin) or Homebrew's folders.
pub fn cli() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    std::env::var_os("NEXAPHOTO_CLI")
        .map(PathBuf::from)
        .into_iter()
        .chain([PathBuf::from("/Applications/NexaPhoto.app/Contents/MacOS/nexaphoto-cli")])
        .chain(home.map(|h| h.join(".local/bin/nexaphoto-cli")))
        .chain(["/opt/homebrew/bin/nexaphoto-cli", "/usr/local/bin/nexaphoto-cli"].map(PathBuf::from))
        .find(|p| p.is_file())
}

/// The `nexaphoto-cli run` arguments after the input file that `tool` takes, for an image of
/// `width` × `height` pixels.
fn steps(tool: &Tool, width: u64, height: u64) -> Vec<String> {
    let cmd = |id: &str, params: serde_json::Value| ["--cmd".to_string(), id.to_string(), "--params".to_string(), params.to_string()];
    match tool {
        Tool::Expand(by) => {
            let (mx, my) = ((width as f64 * by).round() as u64, (height as f64 * by).round() as u64);
            let (w, h) = (width + 2 * mx, height + 2 * my);
            [
                cmd("image.canvasSize", json!({"width": w, "height": h, "anchor": "center", "extensionColor": "transparent"})),
                cmd("select.rect", json!({"x": 0, "y": 0, "width": w, "height": h})),
                cmd("select.rect", json!({"x": mx, "y": my, "width": width, "height": height, "mode": "subtract"})),
                cmd("edit.contentAwareFill", json!({"output": "current"})),
            ]
            .concat()
        }
        Tool::Erase { area: [x, y, w, h], ellipse, .. } => [
            cmd("select.rect", json!({"x": x, "y": y, "width": w, "height": h, "ellipse": ellipse})),
            cmd("edit.contentAwareFill", json!({"output": "current"})),
        ]
        .concat(),
        Tool::RemoveBackground => vec!["--cmd".into(), "layer.removeBackground".into()],
        Tool::Upscale => vec![
            "--cmd".into(),
            "image.imageSize".into(),
            "--params".into(),
            json!({"width": width * 2, "height": height * 2, "resample": "preserveDetails"}).to_string(),
        ],
    }
}

/// Run `tool` on layer `id`'s top image paint in the background; the result replaces it when done.
pub(crate) fn process(app: &mut FigApp, id: NodeId, tool: Tool) {
    let Some(exe) = cli() else {
        app.toast(tr("NexaPhoto's command-line tool wasn't found. Put nexaphoto-cli in ~/.local/bin."));
        return;
    };
    let Ok(doc) = app.session.ds().map(|d| d.uid) else { return };
    let Some(r) = app.run("image.data", json!({"ids": [id]})) else { return };
    let Some(Ok(bytes)) = r["data"].as_str().map(|d| base64::engine::general_purpose::STANDARD.decode(d)) else { return };
    let (width, height) = (r["width"].as_u64().unwrap_or(0), r["height"].as_u64().unwrap_or(0));
    let ext = clean(r["format"].as_str().unwrap_or("png"));
    let dir = std::env::temp_dir().join("neoxe-nexaphoto");
    let stem = format!("tool-{doc}-{}-{}", clean(&json!(id).to_string()), std::process::id());
    let (input, output) = (dir.join(format!("{stem}.{ext}")), dir.join(format!("{stem}-out.png")));
    if let Err(e) = std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&input, &bytes)) {
        app.toast(trf("Couldn't write the image for NexaPhoto: {error}", &[("error", &e)]));
        return;
    }
    let (tx, rx) = channel();
    let args = steps(&tool, width, height);
    let spawned = std::thread::Builder::new().name("neoxe-nexaphoto".into()).spawn(move || {
        let run = std::process::Command::new(&exe).arg("run").arg(&input).args(&args).arg("--out").arg(&output).output();
        let result = match run {
            Ok(o) if o.status.success() => std::fs::read(&output).map_err(|e| e.to_string()),
            Ok(o) => Err(String::from_utf8_lossy(&o.stderr).lines().last().unwrap_or("NexaPhoto failed").to_string()),
            Err(e) => Err(e.to_string()),
        };
        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&output);
        let _ = tx.send(result);
    });
    if spawned.is_err() {
        return;
    }
    app.toast(match tool {
        Tool::RemoveBackground => tr("Removing the background…"),
        Tool::Upscale => tr("Upscaling…"),
        Tool::Expand(_) => tr("Expanding the image…"),
        Tool::Erase { .. } => tr("Erasing…"),
    });
    app.nexaphoto.jobs.push(Job { doc, id, tool, result: rx });
}

/// Put finished tool results into their layers (the tab they came from must be the one on show).
fn finish_jobs(app: &mut FigApp) {
    let active = app.session.ds().ok().map(|d| d.uid);
    let open: Vec<u64> = app.session.docs.iter().map(|d| d.uid).collect();
    let mut i = 0;
    while i < app.nexaphoto.jobs.len() {
        let job = &app.nexaphoto.jobs[i];
        if !open.contains(&job.doc) {
            app.nexaphoto.jobs.remove(i);
            continue;
        }
        // shortcut: a result waits while its tab isn't the one on show.
        if Some(job.doc) != active {
            i += 1;
            continue;
        }
        match job.result.try_recv() {
            Err(TryRecvError::Empty) => i += 1,
            Err(TryRecvError::Disconnected) => {
                app.nexaphoto.jobs.remove(i);
            }
            Ok(result) => {
                let Job { id, tool, .. } = app.nexaphoto.jobs.remove(i);
                match result {
                    Ok(bytes) => {
                        let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
                        // The new picture and what goes with it (a bigger layer, the marks gone) are one undo step.
                        let grouped = app.session.begin_interaction("NexaPhoto").is_ok();
                        app.run("image.replace", json!({"ids": [id], "data": data}));
                        match tool {
                            Tool::Expand(by) => {
                                if let Some(n) = app.session.doc().ok().and_then(|d| d.node(id)).cloned() {
                                    let at = neoxe_doc::anim::motion::base_position(&n);
                                    let props = json!({"x": at.x - n.width * by, "y": at.y - n.height * by, "width": n.width * (1.0 + 2.0 * by), "height": n.height * (1.0 + 2.0 * by)});
                                    app.run("node.set", json!({"id": id, "props": props}));
                                }
                            }
                            Tool::Erase { markers, .. } => {
                                app.run("edit.delete", json!({"ids": markers}));
                                app.run("select.set", json!({"ids": [id]}));
                            }
                            _ => {}
                        }
                        if grouped {
                            let _ = app.session.commit_interaction();
                        }
                    }
                    Err(e) => app.toast(trf("NexaPhoto couldn't do it: {error}", &[("error", &e)])),
                }
            }
        }
    }
}

fn stamp(path: &Path) -> Option<SystemTime> {
    std::fs::metadata(path).and_then(|m| m.modified()).ok()
}

/// A file name part made of letters, digits, spaces and dashes only.
fn clean(s: &str) -> String {
    s.chars().map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' }).take(60).collect::<String>().trim().to_string()
}

/// Write layer `id`'s top image paint to a file and open it in NexaPhoto.
pub(crate) fn start(app: &mut FigApp, id: NodeId) {
    let Ok(doc) = app.session.ds().map(|d| d.uid) else { return };
    let Some(r) = app.run("image.data", json!({"ids": [id]})) else { return };
    let Some(Ok(bytes)) = r["data"].as_str().map(|d| base64::engine::general_purpose::STANDARD.decode(d)) else { return };
    let name = app.session.doc().ok().and_then(|d| d.node(id)).map(|n| clean(&n.name)).unwrap_or_default();
    let ext = clean(r["format"].as_str().unwrap_or("png"));
    let dir = std::env::temp_dir().join("neoxe-nexaphoto");
    let path = dir.join(format!("{name} {doc}-{}.{ext}", clean(&json!(id).to_string())));
    if let Err(e) = std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&path, &bytes)) {
        app.toast(trf("Couldn't write the image for NexaPhoto: {error}", &[("error", &e)]));
        return;
    }
    if !app.services.open_in_app("NexaPhoto", &path) {
        app.toast(tr("NexaPhoto couldn't be opened. Is it in Applications?"));
        return;
    }
    let now = stamp(&path);
    app.nexaphoto.list.retain(|e| e.path != path);
    app.nexaphoto.list.push(Edit { path, doc, id, applied: now, seen: now });
    app.toast(tr("Opened in NexaPhoto. Save there to update the image."));
}

/// Bring saves made in NexaPhoto into their layers. Called every frame.
pub(crate) fn poll(app: &mut FigApp, ctx: &egui::Context) {
    if !app.nexaphoto.jobs.is_empty() {
        // Results arrive while the window sits idle.
        ctx.request_repaint_after(Duration::from_millis(150));
        finish_jobs(app);
    }
    if app.nexaphoto.list.is_empty() {
        return;
    }
    // A save comes in while the window sits idle behind NexaPhoto.
    ctx.request_repaint_after(EVERY);
    let now = Instant::now();
    if app.nexaphoto.next.is_some_and(|t| now < t) {
        return;
    }
    app.nexaphoto.next = Some(now + EVERY);
    // Closed tabs' edits go.
    let open: Vec<u64> = app.session.docs.iter().map(|d| d.uid).collect();
    app.nexaphoto.list.retain(|e| open.contains(&e.doc));
    let active = app.session.ds().ok().map(|d| d.uid);
    for i in (0..app.nexaphoto.list.len()).rev() {
        let e = &mut app.nexaphoto.list[i];
        let time = stamp(&e.path);
        let settled = time.is_some() && time == e.seen && time != e.applied;
        e.seen = time;
        // shortcut: only the tab on show takes a save; another tab's waits until it is shown.
        if !settled || Some(e.doc) != active {
            continue;
        }
        e.applied = time;
        let (path, id) = (e.path.clone(), e.id);
        if app.session.doc().ok().and_then(|d| d.node(id)).is_none() {
            app.nexaphoto.list.remove(i);
            continue;
        }
        match std::fs::read(&path) {
            Ok(bytes) => {
                let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
                app.run("image.replace", json!({"ids": [id], "data": data}));
            }
            Err(e) => app.toast(trf("Couldn't read the image saved in NexaPhoto: {error}", &[("error", &e)])),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Tool, clean, steps};

    #[test]
    fn expand_fills_the_new_border_and_erase_the_marked_area() {
        let a = steps(&Tool::Expand(0.25), 320, 240);
        assert_eq!(a.iter().filter(|s| *s == "--cmd").count(), 4);
        let size: serde_json::Value = serde_json::from_str(&a[3]).unwrap();
        assert_eq!((size["width"].as_u64(), size["height"].as_u64()), (Some(480), Some(360)));
        let inner: serde_json::Value = serde_json::from_str(&a[11]).unwrap();
        assert_eq!((inner["x"].as_u64(), inner["y"].as_u64(), inner["mode"].as_str()), (Some(80), Some(60), Some("subtract")));
        assert_eq!(a[13], "edit.contentAwareFill");
        let e = steps(&Tool::Erase { area: [10, 20, 30, 40], ellipse: true, markers: vec![] }, 320, 240);
        let sel: serde_json::Value = serde_json::from_str(&e[3]).unwrap();
        assert_eq!((sel["x"].as_u64(), sel["height"].as_u64(), sel["ellipse"].as_bool()), (Some(10), Some(40), Some(true)));
    }

    #[test]
    fn upscale_doubles_the_pixels_and_keeps_detail() {
        let a = steps(&Tool::Upscale, 320, 240);
        assert_eq!(a[1], "image.imageSize");
        let p: serde_json::Value = serde_json::from_str(&a[3]).unwrap();
        assert_eq!((p["width"].as_u64(), p["height"].as_u64(), p["resample"].as_str()), (Some(640), Some(480), Some("preserveDetails")));
        assert_eq!(steps(&Tool::RemoveBackground, 1, 1), ["--cmd", "layer.removeBackground"]);
    }

    #[test]
    fn file_names_keep_only_safe_characters() {
        assert_eq!(clean("Hero / photo:1"), "Hero _ photo_1");
        assert_eq!(clean("  "), "");
        assert_eq!(clean(&"x".repeat(100)).len(), 60);
    }
}
