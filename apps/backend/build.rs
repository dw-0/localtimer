use std::process::Command;

/// Run a command and return its trimmed stdout, or None on any failure.
fn cmd_output(program: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(program).args(args).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

fn main() {
    tauri_build::build();

    // Build metadata for the About pane. CI may override any of these via
    // environment variables; locally they fall back to git / the build date.
    println!("cargo:rerun-if-changed=build.rs");
    if let Some(sha) = std::env::var("LOCALTIMER_GIT_SHA").ok().filter(|s| !s.is_empty())
        .or_else(|| cmd_output("git", &["rev-parse", "HEAD"]))
    {
        println!("cargo:rustc-env=LOCALTIMER_GIT_SHA={sha}");
    }
    if let Some(date) = std::env::var("LOCALTIMER_BUILD_DATE").ok().filter(|s| !s.is_empty())
        .or_else(|| cmd_output("date", &["-u", "+%Y-%m-%d"]))
    {
        println!("cargo:rustc-env=LOCALTIMER_BUILD_DATE={date}");
    }
    if let Some(n) = std::env::var("LOCALTIMER_BUILD_NUMBER").ok().filter(|s| !s.is_empty())
        .or_else(|| cmd_output("git", &["rev-list", "--count", "HEAD"]))
    {
        println!("cargo:rustc-env=LOCALTIMER_BUILD_NUMBER={n}");
    }
}
