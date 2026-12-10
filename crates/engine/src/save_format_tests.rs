//! Saving writes `.fig` (the default) or `.neoxe` by the file's extension.

use std::path::PathBuf;
use std::sync::Arc;

use neoxe_format::Version;
use serde_json::{Value, json};

use crate::{DocState, EngineError, Session};

struct SaveFiles {
    dir: PathBuf,
    files: Vec<PathBuf>,
}

impl SaveFiles {
    fn new() -> Self {
        // Tests run in parallel and the clock can read the same for two of them (macOS counts
        // microseconds), so a counter keeps their folders apart.
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("neoxe-save-formats-{}-{stamp}-{n}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        Self { dir, files: Vec::new() }
    }

    fn path(&mut self, name: &str) -> PathBuf {
        let path = self.dir.join(name);
        self.files.push(path.clone());
        path
    }
}

impl Drop for SaveFiles {
    fn drop(&mut self) {
        for path in &self.files {
            let _ = std::fs::remove_file(path);
            let _ = std::fs::remove_dir(path);
        }
        let _ = std::fs::remove_dir(&self.dir);
    }
}

fn rect(s: &mut Session, name: &str) {
    s.execute("shape.rectangle", &json!({"name": name, "x": 10, "y": 20, "width": 30, "height": 40})).unwrap();
}

fn assert_versions_unchanged(after: &[Version], before: &[Version]) {
    assert_eq!(after.len(), before.len());
    for (after, before) in after.iter().zip(before) {
        assert_eq!(
            (&after.id, &after.name, &after.description, after.time, after.auto),
            (&before.id, &before.name, &before.description, before.time, before.auto)
        );
        assert_eq!(*after.document().unwrap(), *before.document().unwrap());
    }
}

fn assert_save_state_unchanged(s: &Session, before: &DocState, recent: &[String]) {
    let after = s.ds().unwrap();
    assert_eq!(after.path, before.path);
    assert_eq!(after.is_dirty(), before.is_dirty());
    assert_eq!(after.versions_changed, before.versions_changed);
    assert!(Arc::ptr_eq(&after.doc, &before.doc));
    assert!(Arc::ptr_eq(&after.saved_doc, &before.saved_doc));
    assert_eq!(
        after.preview.as_ref().map(|p| (&p.id, &p.name, p.time, &p.selection, p.page)),
        before.preview.as_ref().map(|p| (&p.id, &p.name, p.time, &p.selection, p.page))
    );
    if let (Some(after), Some(before)) = (&after.preview, &before.preview) {
        assert!(Arc::ptr_eq(&after.doc, &before.doc));
    }
    assert_eq!((&after.selection, after.page), (&before.selection, before.page));
    assert_versions_unchanged(&after.versions, &before.versions);
    assert_eq!(after.branches.len(), before.branches.len());
    for (after, before) in after.branches.iter().zip(&before.branches) {
        assert_eq!(
            (&after.id, &after.name, after.time, after.client, after.state),
            (&before.id, &before.name, before.time, before.client, before.state)
        );
        assert_eq!(*after.base, *before.base);
        assert_eq!(*after.head, *before.head);
        assert_versions_unchanged(&after.versions, &before.versions);
    }
    for (after, before) in [(&after.history.undo, &before.history.undo), (&after.history.redo, &before.history.redo)] {
        assert_eq!(after.len(), before.len());
        for (after, before) in after.iter().zip(before) {
            assert_eq!((&after.label, &after.selection, after.page), (&before.label, &before.selection, before.page));
            assert!(Arc::ptr_eq(&after.doc, &before.doc));
        }
    }
    assert_eq!(s.prefs.recent_files, recent);
}

#[test]
fn saving_to_another_file_names_the_document_after_it() {
    let mut files = SaveFiles::new();
    let path = files.path("Redis.neoxe");
    let copy = files.path("Redis copy.neoxe");
    let manual_copy = files.path("Other.neoxe");
    let mut s = Session::new();
    s.execute("file.saveAs", &json!({"path": path.to_string_lossy()})).unwrap();
    assert_eq!(s.ds().unwrap().doc.name, "Redis");
    assert!(!s.ds().unwrap().is_dirty());
    assert_eq!(neoxe_format::load_bytes(&std::fs::read(&path).unwrap()).unwrap().0.name, "Redis");

    let mut reopened = Session::empty();
    reopened.execute("file.open", &json!({"path": path.to_string_lossy()})).unwrap();
    assert_eq!(reopened.ds().unwrap().doc.name, "Redis");

    s.execute("file.saveAs", &json!({"path": copy.to_string_lossy()})).unwrap();
    assert_eq!(s.ds().unwrap().doc.name, "Redis copy");
    s.execute("file.rename", &json!({"name": "Chosen: title"})).unwrap();
    s.execute("file.save", &json!({})).unwrap();
    assert_eq!(s.ds().unwrap().doc.name, "Chosen: title", "saving to the same file keeps a name given here");
    s.execute("file.saveAs", &json!({"path": manual_copy.to_string_lossy()})).unwrap();
    assert_eq!(s.ds().unwrap().doc.name, "Other", "a name given here too");
    assert_eq!(neoxe_format::load_bytes(&std::fs::read(&manual_copy).unwrap()).unwrap().0.name, "Other");

    // A file without one on disk yet: imported, here with its source's name.
    let imported = files.path("Imported.neoxe");
    let mut i = Session::new();
    i.execute("file.rename", &json!({"name": "ШИМ"})).unwrap();
    i.execute("file.saveAs", &json!({"path": imported.to_string_lossy()})).unwrap();
    assert_eq!(i.ds().unwrap().doc.name, "Imported");
}

#[test]
fn opening_an_older_file_uses_its_filename_only_for_the_default_title() {
    let mut files = SaveFiles::new();
    let old_path = files.path("Redis.neoxe");
    let named_path = files.path("Other.neoxe");
    let mut original = Session::new();
    std::fs::write(&old_path, crate::cmd::file::file_bytes(original.ds().unwrap()).unwrap()).unwrap();
    original.execute("file.rename", &json!({"name": "Chosen title"})).unwrap();
    std::fs::write(&named_path, crate::cmd::file::file_bytes(original.ds().unwrap()).unwrap()).unwrap();

    let mut reopened = Session::empty();
    reopened.execute("file.open", &json!({"path": old_path.to_string_lossy()})).unwrap();
    assert_eq!(reopened.ds().unwrap().doc.name, "Redis");
    reopened.execute("file.open", &json!({"path": named_path.to_string_lossy()})).unwrap();
    assert_eq!(reopened.ds().unwrap().doc.name, "Chosen title");
}

fn read_fig(path: &std::path::Path, result: &Value) -> neoxe_doc::Document {
    let bytes = std::fs::read(path).unwrap();
    assert_eq!(result["format"], "fig");
    assert_eq!(result["bytes"], bytes.len());
    assert!(result["warnings"].is_array());
    assert!(neoxe_format::load_bytes(&bytes).is_err(), "a .fig file must not contain native NeoXe data");
    neoxe_format::fig::import(&bytes, "Copy").unwrap().0
}

/// The tab now belongs to the `.fig` file at `path`: saved, named after it, and in Recent.
fn assert_saved_to(s: &Session, path: &std::path::Path) {
    let ds = s.ds().unwrap();
    assert_eq!(ds.path.as_deref(), path.to_str());
    assert!(!ds.is_dirty());
    assert_eq!(ds.doc.name, path.file_stem().unwrap().to_string_lossy());
    assert!(s.prefs.recent_files.iter().any(|f| f == path.to_str().unwrap()));
}

#[test]
fn saving_as_fig_makes_the_fig_file_the_documents_file() {
    let mut files = SaveFiles::new();
    let native = files.path("design.neoxe");
    let fig = files.path("design copy.fig");
    let mut s = Session::new();
    rect(&mut s, "Saved rectangle");
    s.execute("file.saveAs", &json!({"path": native.to_string_lossy()})).unwrap();
    let saved = std::fs::read(&native).unwrap();
    rect(&mut s, "New rectangle");
    s.execute("comment.add", &json!({"x": 0, "y": 0, "text": "Left out"})).unwrap();
    s.execute("file.saveVersion", &json!({"name": "Before"})).unwrap();

    let result = s.execute("file.saveAs", &json!({"path": fig.to_string_lossy()})).unwrap();
    let written = read_fig(&fig, &result);
    assert!(written.nodes().any(|n| n.name == "New rectangle"));
    let warnings = result["warnings"].as_array().unwrap();
    assert!(warnings.iter().any(|w| w == "comments were left out"), "{warnings:?}");
    assert!(warnings.iter().any(|w| w.as_str().unwrap().starts_with("version history was left out")), "{warnings:?}");
    assert_saved_to(&s, &fig);
    assert_eq!(std::fs::read(&native).unwrap(), saved, "the .neoxe file stays as it was");

    // Save writes the .fig file again.
    rect(&mut s, "Later rectangle");
    assert!(s.ds().unwrap().is_dirty());
    let again = s.execute("file.save", &json!({})).unwrap();
    assert!(read_fig(&fig, &again).nodes().any(|n| n.name == "Later rectangle"));
    assert_saved_to(&s, &fig);
    assert_eq!(std::fs::read(&native).unwrap(), saved);
}

#[test]
fn saving_a_new_document_as_fig_marks_it_saved() {
    let mut files = SaveFiles::new();
    let fig = files.path("new.fig");
    let mut s = Session::new();
    rect(&mut s, "Unsaved rectangle");
    let result = s.execute("file.saveAs", &json!({"path": fig.to_string_lossy()})).unwrap();
    assert!(read_fig(&fig, &result).nodes().any(|n| n.name == "Unsaved rectangle"));
    assert_eq!(result["warnings"], json!([]), "nothing was left out");
    assert_saved_to(&s, &fig);

    let mut reopened = Session::empty();
    reopened.execute("file.open", &json!({"path": fig.to_string_lossy()})).unwrap();
    assert!(reopened.doc().unwrap().nodes().any(|n| n.name == "Unsaved rectangle"));
}

#[test]
fn an_empty_document_saves_as_fig() {
    let mut files = SaveFiles::new();
    let fig = files.path("empty.fig");
    let mut s = Session::new();
    let result = s.execute("file.saveAs", &json!({"path": fig.to_string_lossy()})).unwrap();
    let written = read_fig(&fig, &result);
    assert_eq!(written.pages.len(), 1);
    assert_eq!(written.node_count(), 1);
    assert_saved_to(&s, &fig);
}

#[test]
fn fig_save_commands_accept_uppercase_extension() {
    let mut files = SaveFiles::new();
    for (index, command) in ["file.save", "file.saveAs"].into_iter().enumerate() {
        let fig = files.path(&format!("copy-{index}.FIG"));
        let mut s = Session::new();
        rect(&mut s, command);
        let result = s.execute(command, &json!({"path": fig.to_string_lossy()})).unwrap();
        assert!(read_fig(&fig, &result).nodes().any(|n| n.name == command));
        assert_saved_to(&s, &fig);
    }
}

#[test]
fn a_file_with_branches_is_not_saved_as_fig() {
    let mut files = SaveFiles::new();
    let native = files.path("main.neoxe");
    let fig = files.path("branch.fig");
    let mut s = Session::new();
    rect(&mut s, "Main rectangle");
    s.execute("file.save", &json!({"path": native.to_string_lossy()})).unwrap();
    s.execute("branch.create", &json!({"name": "Explore"})).unwrap();
    rect(&mut s, "Branch rectangle");
    s.execute("branch.list", &json!({})).unwrap();
    let recent = s.prefs.recent_files.clone();
    for command in ["file.save", "file.saveAs"] {
        let err = s.execute(command, &json!({"path": fig.to_string_lossy()})).unwrap_err().to_string();
        assert!(err.contains("branches, which a .fig file can't keep"), "{err}");
        assert!(!fig.exists());
        assert_eq!(s.docs[0].path.as_deref(), native.to_str());
        assert_eq!(s.prefs.recent_files, recent);
    }
    // The .neoxe file keeps them.
    s.execute("file.save", &json!({})).unwrap();
    let persisted = neoxe_format::load_bytes_with_versions(&std::fs::read(&native).unwrap()).unwrap();
    assert!(persisted.branches[0].head.nodes().any(|n| n.name == "Branch rectangle"));
}

#[test]
fn fig_write_failure_keeps_save_state() {
    let mut files = SaveFiles::new();
    let blocked = files.path("blocked.fig");
    std::fs::create_dir(&blocked).unwrap();
    let missing = files.path("missing/copy.fig");
    let mut s = Session::new();
    rect(&mut s, "Kept rectangle");
    let before = s.ds().unwrap().clone();
    for command in ["file.save", "file.saveAs"] {
        for path in [&blocked, &missing] {
            assert!(s.execute(command, &json!({"path": path.to_string_lossy()})).is_err());
            assert_save_state_unchanged(&s, &before, &[]);
            assert!(!PathBuf::from(format!("{}.tmp-neoxe", path.display())).exists());
        }
    }
}

#[test]
fn save_as_without_extension_takes_fig() {
    let mut files = SaveFiles::new();
    let requested = files.dir.join("plain");
    let fig = files.path("plain.fig");
    let mut s = Session::new();
    rect(&mut s, "Plain rectangle");
    let result = s.execute("file.saveAs", &json!({"path": requested.to_string_lossy()})).unwrap();
    assert_eq!(result["path"], fig.to_string_lossy().as_ref());
    assert!(!requested.exists());
    assert!(read_fig(&fig, &result).nodes().any(|n| n.name == "Plain rectangle"));
    assert_saved_to(&s, &fig);
}

#[test]
fn neoxe_stays_available_and_keeps_history() {
    let mut files = SaveFiles::new();
    let native = files.path("kept.neoxe");
    let mut s = Session::new();
    rect(&mut s, "A");
    s.execute("file.saveVersion", &json!({"name": "A only"})).unwrap();
    let result = s.execute("file.saveAs", &json!({"path": native.to_string_lossy()})).unwrap();
    assert_ne!(result["format"], "fig");
    let loaded = neoxe_format::load_bytes_with_versions(&std::fs::read(&native).unwrap()).unwrap();
    assert_eq!(loaded.versions[0].name, "A only");
}

#[test]
fn fig_save_from_version_preview_writes_current_document() {
    let mut files = SaveFiles::new();
    for (index, command) in ["file.save", "file.saveAs"].into_iter().enumerate() {
        let fig = files.path(&format!("version-{index}.FIG"));
        let mut s = Session::new();
        rect(&mut s, "A");
        s.execute("file.saveVersion", &json!({"name": "A only"})).unwrap();
        rect(&mut s, "B");
        s.execute("version.preview", &json!({"index": 0})).unwrap();
        let result = s.execute(command, &json!({"path": fig.to_string_lossy()})).unwrap();
        assert!(s.ds().unwrap().preview.is_none());
        let written = read_fig(&fig, &result);
        assert!(written.nodes().any(|n| n.name == "A"));
        assert!(written.nodes().any(|n| n.name == "B"), "a save writes the document, not the version shown");
        assert_saved_to(&s, &fig);
    }
}

#[test]
fn pending_save_choice_keeps_version_preview() {
    let mut files = SaveFiles::new();
    for (index, (command, native_path)) in [("file.saveAs", false), ("file.saveAs", true), ("file.save", false)].into_iter().enumerate() {
        let mut s = Session::new();
        rect(&mut s, "A");
        s.execute("file.saveVersion", &json!({"name": "A only"})).unwrap();
        if native_path {
            let native = files.path(&format!("saved-{index}.neoxe"));
            s.execute("file.save", &json!({"path": native.to_string_lossy()})).unwrap();
        }
        rect(&mut s, "B");
        s.execute("version.preview", &json!({"index": 0})).unwrap();
        let before = s.ds().unwrap().clone();
        let recent = s.prefs.recent_files.clone();
        assert!(matches!(s.execute(command, &json!({})), Err(EngineError::Disabled(..))));
        assert_eq!(s.ui_requests.last().unwrap().kind, "dialog.saveAs");
        assert_save_state_unchanged(&s, &before, &recent);
    }
}

#[test]
fn native_save_from_version_preview_writes_current_document() {
    let mut files = SaveFiles::new();
    for (index, (command, explicit)) in [("file.save", false), ("file.save", true), ("file.saveAs", true)].into_iter().enumerate() {
        let native = files.path(&format!("native-version-{index}.neoxe"));
        let mut s = Session::new();
        rect(&mut s, "A");
        s.execute("file.saveVersion", &json!({"name": "A only"})).unwrap();
        s.execute("file.save", &json!({"path": native.to_string_lossy()})).unwrap();
        rect(&mut s, "B");
        s.execute("version.preview", &json!({"index": 0})).unwrap();
        let undo = s.ds().unwrap().history.undo.len();
        let params = if explicit { json!({"path": native.to_string_lossy()}) } else { json!({}) };
        s.execute(command, &params).unwrap();
        assert!(s.ds().unwrap().preview.is_none());
        assert!(!s.ds().unwrap().is_dirty());
        assert_eq!(s.ds().unwrap().history.undo.len(), undo);
        assert_eq!(s.ds().unwrap().path.as_deref(), native.to_str());
        let loaded = neoxe_format::load_bytes_with_versions(&std::fs::read(&native).unwrap()).unwrap();
        assert!(loaded.doc.nodes().any(|n| n.name == "A"));
        assert!(loaded.doc.nodes().any(|n| n.name == "B"));
        assert!(!loaded.versions[0].document().unwrap().nodes().any(|n| n.name == "B"));
    }
}

#[test]
fn an_opened_fig_file_asks_before_it_is_saved_over() {
    let mut files = SaveFiles::new();
    let fig = files.path("from figma.fig");
    let mut source = Session::new();
    rect(&mut source, "Original");
    source.execute("file.saveAs", &json!({"path": fig.to_string_lossy()})).unwrap();
    let original = std::fs::read(&fig).unwrap();

    // Opening a .fig file imports it: the first Save asks where, so a file from elsewhere isn't
    // replaced without the person choosing it.
    let mut s = Session::empty();
    s.execute("file.open", &json!({"path": fig.to_string_lossy()})).unwrap();
    assert_eq!(s.ds().unwrap().path, None);
    assert_eq!(s.ds().unwrap().doc.name, "from figma");
    rect(&mut s, "Added here");
    assert!(matches!(s.execute("file.save", &json!({})), Err(EngineError::Disabled(..))));
    assert_eq!(s.ui_requests.last().unwrap().kind, "dialog.saveAs");
    assert_eq!(std::fs::read(&fig).unwrap(), original);

    // Choosing the same file saves it as .fig, and later Saves go there.
    let result = s.execute("file.saveAs", &json!({"path": fig.to_string_lossy()})).unwrap();
    let written = read_fig(&fig, &result);
    assert!(written.nodes().any(|n| n.name == "Original"));
    assert!(written.nodes().any(|n| n.name == "Added here"));
    assert_saved_to(&s, &fig);
}

#[test]
fn auto_save_of_a_fig_file_writes_fig() {
    let mut files = SaveFiles::new();
    let fig = files.path("auto.fig");
    let mut s = Session::new();
    s.execute("file.saveAs", &json!({"path": fig.to_string_lossy()})).unwrap();
    rect(&mut s, "Auto-saved");
    let snapshot = crate::cmd::file::FileSnapshot::of(s.ds().unwrap());
    let bytes = snapshot.encode().unwrap();
    assert!(snapshot.save(&mut s, &bytes).unwrap());
    let written = std::fs::read(&fig).unwrap();
    assert!(neoxe_format::load_bytes(&written).is_err(), "auto-save must not write native data under .fig");
    assert!(neoxe_format::fig::import(&written, "auto").unwrap().0.nodes().any(|n| n.name == "Auto-saved"));
    assert!(!s.ds().unwrap().is_dirty());
}

#[test]
fn a_file_with_more_layers_than_fig_holds_is_not_saved_as_fig() {
    let mut files = SaveFiles::new();
    let fig = files.path("huge.fig");
    let native = files.path("huge.neoxe");
    let mut s = Session::new();
    {
        let doc = s.doc_mut().unwrap();
        let page = doc.first_page().unwrap();
        for i in 0..=neoxe_format::rest::MAX_NODES {
            doc.create(page, neoxe_doc::NodeKind::Rectangle, "r", (i % 1000) as f64, (i / 1000) as f64, 1.0, 1.0).unwrap();
        }
    }
    let err = s.execute("file.saveAs", &json!({"path": fig.to_string_lossy()})).unwrap_err().to_string();
    assert!(err.contains("more layers than a .fig file can hold"), "{err}");
    assert!(!fig.exists());
    assert_eq!(s.ds().unwrap().path, None);
    // `.neoxe` keeps every layer.
    s.execute("file.saveAs", &json!({"path": native.to_string_lossy()})).unwrap();
    assert!(!s.ds().unwrap().is_dirty());
}
