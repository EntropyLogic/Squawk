#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    // The SDR worker is this same executable in a separate process (Phase 4, ADR-004).
    if std::env::args().nth(1).as_deref() == Some(squawk_lib::sdr::worker::FLAG) { std::process::exit(squawk_lib::sdr::worker::main()); }
    squawk_lib::run();
}
