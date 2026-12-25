// The launchers CI job runs on Ubuntu. A local POSIX npx fixture exercises the
// real Rust executable without accessing npm or requiring Node.js.
#![cfg(unix)]

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static NEXT_FIXTURE: AtomicUsize = AtomicUsize::new(0);

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let serial = NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "okproof-launcher-{}-{stamp}-{serial}",
            std::process::id()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn with_npx(&self) {
        let path = self.0.join("npx");
        fs::write(
            &path,
            "#!/bin/sh\nprintf 'arg:<%s>\\n' \"$@\"\nprintf 'fixture stderr\\n' >&2\nexit \"$OKPROOF_FIXTURE_EXIT\"\n",
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    fn run(&self, args: &[&str], status: &str) -> Output {
        // Do not mutate process-global PATH; each child sees only its own fixture.
        Command::new(env!("CARGO_BIN_EXE_okproof"))
            .env_clear()
            .env("PATH", &self.0)
            .env("OKPROOF_FIXTURE_EXIT", status)
            .current_dir(&self.0)
            .args(args)
            .output()
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn forwards_help_and_version_to_the_exact_npm_package_version() {
    let fixture = Fixture::new();
    fixture.with_npx();
    for flag in ["--help", "--version"] {
        let result = fixture.run(&[flag], "0");
        assert_eq!(result.status.code(), Some(0));
        assert_eq!(
            String::from_utf8(result.stdout).unwrap(),
            format!(
                "arg:<--yes>\narg:<okproof@{}>\narg:<{flag}>\n",
                env!("CARGO_PKG_VERSION")
            )
        );
        assert_eq!(result.stderr, b"fixture stderr\n");
    }
}

#[test]
fn preserves_argument_boundaries_and_the_child_exit_status() {
    let fixture = Fixture::new();
    fixture.with_npx();
    let result = fixture.run(
        &["gate", "--results", "path with spaces.xml", "--json", ""],
        "7",
    );
    assert_eq!(result.status.code(), Some(7));
    assert_eq!(
        String::from_utf8(result.stdout).unwrap(),
        format!(
            "arg:<--yes>\narg:<okproof@{}>\narg:<gate>\narg:<--results>\narg:<path with spaces.xml>\narg:<--json>\narg:<>\n",
            env!("CARGO_PKG_VERSION")
        )
    );
    assert_eq!(result.stderr, b"fixture stderr\n");
}

#[test]
fn missing_npx_returns_a_clear_prerequisite_message() {
    let fixture = Fixture::new();
    let result = fixture.run(&["--help"], "0");
    assert_eq!(result.status.code(), Some(127));
    assert!(result.stdout.is_empty());
    let stderr = String::from_utf8(result.stderr).unwrap();
    assert!(stderr.contains("okproof needs Node.js 20 or newer"), "{stderr}");
    assert!(stderr.contains("https://nodejs.org"), "{stderr}");
}
