//! Edit in NexaPhoto: a layer's image goes to NexaPhoto as a file of its own, and each save made
//! there comes back into the layer's image paint (`image.replace`, one undo step per save).

use std::path::{Path, PathBuf};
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

/// The images out for editing in NexaPhoto.
#[derive(Default)]
pub struct Edits {
    list: Vec<Edit>,
    next: Option<Instant>,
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
    use super::clean;

    #[test]
    fn file_names_keep_only_safe_characters() {
        assert_eq!(clean("Hero / photo:1"), "Hero _ photo_1");
        assert_eq!(clean("  "), "");
        assert_eq!(clean(&"x".repeat(100)).len(), 60);
    }
}
