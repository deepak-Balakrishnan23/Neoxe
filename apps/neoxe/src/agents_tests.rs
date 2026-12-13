#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic)]

use super::*;
use std::path::PathBuf;
use std::sync::Mutex;

use neoxe_engine::events::EventLog;
use neoxe_ui_egui::ControlRequest;


type Queue = Arc<Mutex<Vec<ControlRequest>>>;

/// A plain token file: the owner-only writer is craft-control's, tested there (see [`WriteToken`]).
fn plain(_: &auth::App, path: &Path, token: &str) -> std::io::Result<()> {
    std::fs::create_dir_all(path.parent().unwrap())?;
    std::fs::write(path, format!("{token}\n"))
}

/// The real `--control` server over `queue`, with no window to answer.
fn server(queue: &Queue) -> impl FnMut(TcpListener, String, Option<Arc<Roots>>) -> std::io::Result<Running> + use<> {
    let queue = queue.clone();
    move |listener, token, roots| {
        crate::control_server::serve_listener(listener, token, roots, queue.clone(), Arc::new(Mutex::new(None)), Arc::new(EventLog::default()))
    }
}

fn control_folder() -> Option<PathBuf> {
    Some(std::env::temp_dir().join(format!("neoxe-agents-port-{}", std::process::id())))
}

fn no_env(_: &str) -> Option<OsString> {
    None
}

// `--control PORT` binds before it writes the token file: a second launch on a port the first
// holds fails without replacing the first one's token.
#[test]
fn a_second_launch_on_a_taken_port_keeps_the_first_ones_token() {
    let app = auth::App { name: APP_NAME, data_dir: control_folder, env: no_env, utc, default_port: DEFAULT_PORT };
    let queue: Queue = Arc::new(Mutex::new(Vec::new()));
    let mut serve = server(&queue);
    let port = TcpListener::bind(("127.0.0.1", 0)).unwrap().local_addr().unwrap().port();
    let first = serve_port_with(&app, plain, port, Duration::ZERO, false, &mut serve).unwrap();
    let file = app.token_path(port).unwrap();
    let token = std::fs::read_to_string(&file).unwrap();
    assert!(serve_port_with(&app, plain, port, Duration::ZERO, false, &mut serve).is_err(), "the port is taken");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), token, "the running app's token stays");
    first.stop();
    let _ = std::fs::remove_dir_all(control_folder().unwrap());
}
