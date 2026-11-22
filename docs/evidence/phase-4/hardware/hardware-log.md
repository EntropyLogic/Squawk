# Phase 4 hardware log (RTL-SDR Blog V4, macOS 26.5.2 arm64, 2026-11-22)

Output of `cargo test --lib -- --ignored --test-threads 1 --nocapture hardware_sdr_…` (`src-tauri/src/sdr/hardware_tests.rs`), unedited except that driver log lines on stderr ("Found Rafael Micro R828D tuner", "RTL-SDR Blog V4 Detected", "[INFO] Using format CF32", "[INFO] Opening Generic RTL2832U OEM :: <serial>") and blank lines are left out. The device serial and all station frequencies are withheld. Gain was fixed at 40 dB with the stock antenna; nothing else on the device was changed.

## Run A: discovery, stream stability, FM band scan, stop/reopen

In this run, "open" reads 0–2 ms for most rates: the demodulator control sent at t=0 made the engine report "streaming" before the device had opened. That bug was fixed (controls sent while opening now report "starting") and stability was re-run as Run B, which shows the real open times.

```text
receiver 0: driver=rtlsdr label="RTLSDRBlog Blog V4" tuner=Some("Rafael Micro R828D")
ok
rate 0.96 MS/s: open    2 ms, delivered 0.9593 MS/s (-0.075 %, ±3.6 % measurable), min 3-s window 0.920 MS/s, overflows 0, dropped 0, timeouts 0, worker CPU 2.9 % (spectrum + WFM), max frame 1.09 ms, stop 324 ms, total 8.8 s
rate 1.20 MS/s: open    0 ms, delivered 1.1994 MS/s (-0.048 %, ±3.0 % measurable), min 3-s window 1.151 MS/s, overflows 0, dropped 0, timeouts 0, worker CPU 3.5 % (spectrum + WFM), max frame 0.60 ms, stop 216 ms, total 8.7 s
rate 1.92 MS/s: open    0 ms, delivered 1.9200 MS/s (+0.002 %, ±1.8 % measurable), min 3-s window 1.920 MS/s, overflows 0, dropped 0, timeouts 0, worker CPU 5.3 % (spectrum + WFM), max frame 0.57 ms, stop 107 ms, total 8.6 s
rate 2.40 MS/s: open    0 ms, delivered 2.4001 MS/s (+0.005 %, ±1.6 % measurable), min 3-s window 2.399 MS/s, overflows 0, dropped 0, timeouts 0, worker CPU 7.0 % (spectrum + WFM), max frame 0.85 ms, stop 126 ms, total 8.6 s
ok
FM station #1 (frequency withheld): 35.6 dB above the floor, 19 kHz pilot 66.1 dB, apparent carrier offset -67 Hz (-0.69 ppm)
FM station #2 (frequency withheld): 34.7 dB above the floor, 19 kHz pilot 67.5 dB, apparent carrier offset -194 Hz (-1.98 ppm)
FM station #3 (frequency withheld): 33.2 dB above the floor, 19 kHz pilot 56.5 dB, apparent carrier offset -259 Hz (-2.64 ppm)
ok
5 cycles: open ms [593, 583, 601, 593, 596], stop ms [134, 131, 139, 133, 141]
ok
test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 166 filtered out; finished in 67.99s
```

## Run B: stream stability (after the "starting" fix) and LIVE through the real worker process

```text
rate 0.96 MS/s: open 1047 ms, delivered 0.9587 MS/s (-0.138 %, ±3.6 % measurable), min 3-s window 0.913 MS/s, overflows 0, dropped 0, timeouts 0, worker CPU 2.9 % (spectrum + WFM), max frame 0.87 ms, stop 89 ms, total 8.6 s
rate 1.20 MS/s: open  611 ms, delivered 1.1718 MS/s (-2.351 %, ±3.0 % measurable), min 3-s window 1.160 MS/s, overflows 0, dropped 0, timeouts 0, worker CPU 3.6 % (spectrum + WFM), max frame 2.61 ms, stop 113 ms, total 8.6 s
rate 1.92 MS/s: open  609 ms, delivered 1.9200 MS/s (-0.001 %, ±1.8 % measurable), min 3-s window 1.920 MS/s, overflows 0, dropped 0, timeouts 0, worker CPU 5.5 % (spectrum + WFM), max frame 0.81 ms, stop 122 ms, total 8.6 s
rate 2.40 MS/s: open  601 ms, delivered 2.4001 MS/s (+0.004 %, ±1.6 % measurable), min 3-s window 2.400 MS/s, overflows 0, dropped 0, timeouts 0, worker CPU 6.6 % (spectrum + WFM), max frame 0.64 ms, stop 152 ms, total 8.7 s
ok
test sdr::hardware_tests::hardware_sdr_5_live_through_the_worker_process ... worker process: LIVE after 2078 ms, 210 events (163 marked live), recording 2.5 s / 239904 bytes (not kept), stop 156 ms
ok
test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 168 filtered out; finished in 41.55s
```

## Run C: physical USB unplug while streaming and recording (owner pulled the cable)

Two earlier attempts ended without a result: the test waited only 3 and then 5 minutes, and both times the cable was pulled after the window had closed. A timestamped trail of the second attempt shows the receiver delivering 2.400 MS/s with zero timeouts for the full 300 s, so nothing was missed. The window was extended to 25 minutes for this run. As a separate safeguard, a 3-second no-samples watchdog was added after the first attempt (tested with the simulator: `engine::tests::a_reader_stuck_in_the_driver_is_reported_lost_and_not_waited_for`).

```text
test sdr::hardware_tests::hardware_sdr_6_unplug_is_reported_and_nothing_hangs ... STREAMING: unplug the receiver now
unplug: state lost (Error { code: "SDR_LOST", message: "receiver lost: no samples for 2 seconds" }); loss reported 2028 ms after the last spectrum frame; live false; recording saved: 28.9 s (session lost); stop 24 ms
ok
test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 170 filtered out; finished in 33.61s
```

## Run D: after re-plugging, discovery and 5 more stop/reopen cycles

```text
receiver 0: driver=rtlsdr label="RTLSDRBlog Blog V4" tuner=Some("Rafael Micro R828D")
ok
5 cycles: open ms [599, 589, 602, 586, 589], stop ms [197, 134, 150, 136, 137]
ok
test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 169 filtered out; finished in 7.24s
```

## Owner check in the desktop app

With the real Squawk window (development build) and the V4, the owner checked the Signal lab twice on 2026-11-22:

1. **First attempt:** the waterfall worked, but the audio was "static or a beep". The receiver picker then defaulted to the simulator, whose test station plays a 1 kHz tone, so this was almost certainly the simulator. The Signal lab now searches for receivers on opening and selects the hardware receiver; the simulator must be chosen and its button says "Start simulator".
2. **Second attempt:** green **LIVE** badge, a moving waterfall, and the station clearly audible from the speakers.
