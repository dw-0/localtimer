use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

fn no_display() -> bool {
    std::env::var_os("DISPLAY").is_none() && std::env::var_os("WAYLAND_DISPLAY").is_none()
}

fn instance_already_running() -> bool {
    Command::new("pgrep")
        .args(["-x", "localtimer"])
        .stdin(Stdio::null())
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn exited_within(child: &mut std::process::Child, timeout: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => return false,
        }
    }
    false
}

#[test]
fn second_instance_exits_when_one_is_already_running() {
    if no_display() {
        eprintln!("skipped: no display available");
        return;
    }
    if instance_already_running() {
        eprintln!("skipped: a localtimer instance is already running");
        return;
    }

    let exe = env!("CARGO_BIN_EXE_localtimer");
    // Debug builds register the plugin only on opt-in (devs run several
    // instances at once) — force it on for both.
    let spawn = |exe: &str| {
        Command::new(exe)
            .env("LOCALTIMER_SINGLE_INSTANCE", "1")
            .spawn()
            .expect("failed to start instance")
    };
    let mut first = spawn(exe);
    // give the first instance time to start up and register the single-instance socket
    std::thread::sleep(Duration::from_secs(4));
    assert!(
        first.try_wait().expect("first instance poll").is_none(),
        "first instance died on startup"
    );

    let mut second = spawn(exe);
    // The plugin makes the second process exit immediately (no window, no
    // tray icon); 3s is a headroom bound for slow machines, not an expectation.
    let second_exited = exited_within(&mut second, Duration::from_secs(3));
    if !second_exited {
        second.kill().expect("failed to kill second instance");
    }
    assert!(
        second_exited,
        "second instance did not exit immediately — single-instance enforcement is missing"
    );

    first.kill().expect("failed to kill first instance");
    first.wait().expect("first instance did not exit after kill");
}
