# Phase 1 native launch: in-place upgrade of a real Phase 0 database

- **Date:** 2026-11-20T00:04:24Z · macOS 26.5.2 arm64 · rustc 1.93.1 (01f6ddf75 2026-02-11)
- **Command:** `npm run desktop` on branch `phase-1-analog` (commit 2690b46 + uncommitted UI fixes)
- **Database:** the one created by the Phase 0 native run (`~/Library/Application Support/org.squawk.radio/squawk.sqlite3`). A safety copy was taken to a scratch directory before launch.
- **Hardware attached:** none.

## Before (Phase 0 build)
```text
schema_migrations: 1 initial
channels: 4
channel columns include tone_hz: 1
```

## After first launch of the Phase 1 build (migrated in ~6 s, inspected read-only while running)
```text
version  name                        applied_at              
-------  --------------------------  ------------------------
1        initial                     2026-11-19T20:27:13.763Z
2        profile_v2_device_bindings  2026-11-20T00:04:04.765Z
user_version
------------
2           
id   name                rx_hz      tx_hz  mode  tx_sq_type  rx_sq_type  slot  scan_skip
---  ------------------  ---------  -----  ----  ----------  ----------  ----  ---------
ch1  National Call (RX)  146520000         FM                                           
ch2  UHF Calling (RX)    446000000         FM                                           
ch3  Weather RX          162550000         NFM                                          
ch4  DMR Example (RX)    441000000         DMR                                          
zone_members
------------
3           
seq  action          outcome
---  --------------  -------
1    profile.create  ok     
name                       
---------------------------
audit_log_no_delete        
audit_log_no_update        
device_backups_no_delete   
device_backups_no_update   
device_bindings_no_delete  
device_bindings_no_update  
profile_revisions_no_delete
profile_revisions_no_update
write_plans_no_delete      
write_plans_no_update      
$ PRAGMA foreign_key_check;  (no rows = clean)
$ PRAGMA integrity_check;
ok
```

## Native core process
```text
$ lsof -nP -a -p <squawk> -i
(no sockets)
$ lsof -nP -p <squawk> | grep -E '/dev/(cu|tty)\.|IOUSB'
(no serial/USB device nodes)
```

The CHIRP worker is not started at launch; it starts only when the My radios page asks for CHIRP status. A native window screenshot is still blocked (no Screen Recording permission for the agent's terminal). UI screenshots in `screenshots/` are browser renders: `p1-01` without a native shell, `p1-02`–`p1-09` with the Tauri IPC mocked to replay responses recorded from the real core (`e2e/`); each mocked image carries a visible label.
