//! How `neoxe-cli mcp --attach` finds the app: its settings folder and the token files the app
//! writes there for `--control PORT`.

use std::ffi::OsString;
use std::path::PathBuf;

use craft_control::auth;

/// The port the app listens on for `mcp --live` whenever it runs without `--control`.
pub const LIVE_PORT: u16 = 7979;
/// The app's name in messages and its agent folder's name.
const APP_NAME: &str = "NeoXe";
/// The settings folder's name in the platform folder, as the app has it (`services::APP_ID`).
const SETTINGS_ID: &str = "NeoXe";

/// The stable app's settings folder, resolved as the app does (`apps/neoxe/src/services.rs`):
/// `NEOXE_CONFIG_DIR`, a `portable` marker beside the executable, else `NeoXe` in the
/// platform folder. A Nightly keeps its own profile and never accepts agents.
pub fn settings_dir() -> Option<PathBuf> {
    use craft_settings::{Location, Portable, Rule};
    let probe = craft_settings::Probe { platform_config_dir: platform_dir(), ..Default::default() };
    let resolved = craft_settings::paths::resolve(SETTINGS_ID, &Portable::DEFAULT, &Location::Auto, &probe);
    if resolved.rule == Rule::Fallback {
        return None;
    }
    resolved.dir
}

/// The platform's config folder, read from the environment as the app reads it.
fn platform_dir() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let base = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Application Support"));
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("APPDATA").map(PathBuf::from);
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from).or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")));
    base
}

/// The app's token files, as the app describes them (`apps/neoxe/src/agents.rs`), for
/// `mcp --attach PORT`.
pub fn control_app() -> auth::App {
    auth::App { name: APP_NAME, data_dir: settings_dir, env, utc, default_port: 7979 }
}

fn env(name: &str) -> Option<OsString> {
    std::env::var_os(format!("NEOXE_{name}"))
}

fn utc(secs: u64) -> String {
    format!("{secs} s after 1970")
}
