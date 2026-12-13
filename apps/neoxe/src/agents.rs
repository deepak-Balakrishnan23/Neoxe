//! The control channel and its tokens: `--control PORT` opens NeoXe's own channel on that port
//! for scripts and `neoxe-cli mcp --attach` ([`serve_port`]), with a token.

use std::ffi::OsString;
use std::net::TcpListener;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use craft_control::auth;
use neoxe_engine::file_access::Roots;

use crate::control_server::Running;

/// The app's name in messages.
const APP_NAME: &str = "NeoXe";
/// The port in messages about `--control`; agents get the port Preferences name (any free one by
/// default), written in the connection file.
const DEFAULT_PORT: u16 = 7979;

/// Where NeoXe's token files live and which environment it reads (`NEOXE_CONTROL_DIR`,
/// `NEOXE_CONTROL_TOKEN`). `neoxe-cli` describes the same app.
pub fn control_app() -> auth::App {
    auth::App { name: APP_NAME, data_dir: crate::services::config_dir, env, utc, default_port: DEFAULT_PORT }
}

fn env(name: &str) -> Option<OsString> {
    std::env::var_os(format!("NEOXE_{name}"))
}

fn utc(secs: u64) -> String {
    i64::try_from(secs)
        .ok()
        .and_then(|s| chrono::DateTime::from_timestamp(s, 0))
        .map_or_else(|| format!("{secs} s after 1970"), |t| t.format("%Y-%m-%d %H:%M:%S UTC").to_string())
}

/// The token this launch serves with: the one set on purpose in `NEOXE_CONTROL_TOKEN`, else a
/// new random one.
fn launch_token(app: &auth::App) -> Option<String> {
    app.env_token().or_else(craft_control::server::new_token)
}

/// What serves a bound listener with a token, its requests confined to the roots given (the app's
/// control server; a fake in tests).
pub type Serve<'a> = &'a mut dyn FnMut(TcpListener, String, Option<Arc<Roots>>) -> std::io::Result<Running>;

/// Writes a token file readable only by the user ([`auth::App::write_token_file`]). On Windows that
/// starts a system tool, which in a test binary disturbs the sockets of tests running beside it,
/// so the tests write a plain file instead.
type WriteToken = fn(&auth::App, &Path, &str) -> std::io::Result<()>;

fn owner_only(app: &auth::App, path: &Path, token: &str) -> std::io::Result<()> {
    app.write_token_file(path, token)
}

/// `--control PORT`: bind the port (waiting up to `busy` while an ending launch still holds it),
/// then write this launch's token file and serve. Binding first means a second launch on a taken
/// port never replaces the running app's token. A token that can't be written leaves the channel
/// off.
///
/// `live`: the port the app opens by itself for `neoxe-cli mcp --live` (no `--control`), like
/// Figma's desktop MCP server. Its token stays the one in the token file across launches, so a
/// connector started before the app still signs in, and agents open and save only in ~/NeoXe.
pub fn serve_port(port: u16, busy: Duration, live: bool, serve: Serve) -> Result<Running, String> {
    serve_port_with(&control_app(), owner_only, port, busy, live, serve)
}

/// ~/NeoXe, made if missing: the only folder a live agent opens from or saves to.
fn live_roots() -> Result<Arc<Roots>, String> {
    let dir = std::env::var_os("HOME").filter(|h| !h.is_empty()).map(|h| std::path::PathBuf::from(h).join("NeoXe")).ok_or("no home folder")?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("can't make {}: {e}", dir.display()))?;
    let dir = dir.to_string_lossy().into_owned();
    Roots::new(std::slice::from_ref(&dir), std::slice::from_ref(&dir)).map(Arc::new)
}

/// [`serve_port`] for `app`'s token files, written with `write_token`.
fn serve_port_with(app: &auth::App, write_token: WriteToken, port: u16, busy: Duration, live: bool, serve: Serve) -> Result<Running, String> {
    let listener = crate::control_server::bind(port, busy)
        .map_err(|e| format!("can't bind 127.0.0.1:{port}: {e} (another app may own it; pick another port)"))?;
    let kept = if live { app.client_token(port, None).map(|t| t.token) } else { None };
    let token = kept.or_else(|| launch_token(app)).ok_or("no random token could be made, so the channel stays off")?;
    let file = app.token_path(port).ok_or("no settings folder for the token file, so the channel stays off")?;
    write_token(app, &file, &token).map_err(|e| format!("can't write the token file {}: {e}, so the channel stays off", file.display()))?;
    // The app's own roots, if it was started with any, confine `--control` as before.
    let roots = if live { Some(live_roots()?) } else { None };
    serve(listener, token, roots).map_err(|e| format!("can't start the control server: {e}"))
}


#[cfg(test)]
#[path = "agents_tests.rs"]
mod tests;
