# Phase 0 native launch evidence (macOS)

- **Date:** 2026-11-19T20:29:52Z
- **Host:** macOS 26.5.2 (25F84), arm64; rustc 1.93.1 (01f6ddf75 2026-02-11); Node v20.20.1
- **Command:** `npm run desktop` (Tauri 2 dev: Vite on 127.0.0.1:1420 + `cargo run`)
- **Hardware attached:** none.

## Build and launch

```text
     Running BeforeDevCommand (`npm run dev`)
  VITE v6.4.6  ready in 94 ms
  ➜  Local:   http://127.0.0.1:1420/
     Running DevCommand (`cargo  run --no-default-features --color always --`)
        Info Watching /Users/you/Documents/squawk/squawk-starter/src-tauri for changes...
    Finished `dev` profile [unoptimized + debuginfo] target(s) in 3.30s
     Running `target/debug/squawk`
```

## The native UI reached the Rust core and SQLite (read-only inspection while running)

Data directory permissions: `drwx------` (`~/Library/Application Support/org.squawk.radio`).

```text
version  name     sha256                                                        applied_at              
-------  -------  ------------------------------------------------------------  ------------------------
1        initial  9e3269f3c99e41b082feffda3f70e338a1335ab6dabed5c7e0dd6b6c866a  2026-11-19T20:27:13.763Z
                  5a56                                                                                  
id         head_revision  updated_at              
---------  -------------  ------------------------
demo-home  1              2026-11-19T00:00:00.000Z
id   rx_hz      tx_hz  mode  color_code  time_slot  source
---  ---------  -----  ----  ----------  ---------  ------
ch1  146520000         FM                           manual
ch2  446000000         FM                           manual
ch3  162550000         NFM                          manual
ch4  441000000         DMR   1           1          manual
seq  actor  action          target     outcome  detail_json                                       
---  -----  --------------  ---------  -------  --------------------------------------------------
1    user   profile.create  demo-home  ok       {"channels":4,"contacts":1,"revision":1,"zones":1}
device_backups
--------------
0             
immutability_trigger       
---------------------------
audit_log_no_delete        
audit_log_no_update        
device_backups_no_delete   
device_backups_no_update   
profile_revisions_no_delete
profile_revisions_no_update
```

The starter profile was created by the UI calling `profile_load` (empty) then `profile_save` over Tauri IPC; the Rust core re-parsed and re-validated it, stored frequencies as integer hertz with `tx_hz` NULL (receive-only), and appended a hash-chained audit entry containing counts only (no names, callsigns or paths).

## No network sockets or device handles in the native core process

```text
$ lsof -nP -a -p 75445 -i
(no sockets)
$ lsof -nP -p 75445 | grep -E '/dev/(cu|tty)\.|IOUSB'
(no serial/USB device nodes)
```

## Screenshot: blocked

`screencapture -l <window-id>` returned "could not create image from window" because the terminal running the agent does not hold macOS Screen Recording permission. This was not worked around. Browser-preview screenshots of the same UI are in `screenshots/`. To add a native screenshot, run `npm run desktop` and press Cmd-Shift-4, Space, then click the Squawk window.
