//! SoapySDR C API, loaded at run time (Phase 4, ADR-004). **Receive-only by construction.**
//!
//! Only these symbols are ever resolved: enumerate, make/unmake, sample rate, frequency,
//! gain (mode, value, range), sample-rate list, RX stream setup/activate/read/deactivate/
//! close, and lastError. The stream direction passed to SoapySDR is the constant `RX`;
//! there is no transmit stream, and `writeSetting` is never resolved, so device settings
//! such as bias-tee power, direct sampling or EEPROM-backed values cannot be changed.
//! (A test checks this file for TX and writeSetting symbols.)
//!
//! The library is opened with RTLD_GLOBAL because SoapySDR driver modules resolve
//! SoapySDR's own symbols globally (found in the Phase 4 spike).

use libloading::os::unix::{Library, Symbol, RTLD_GLOBAL, RTLD_NOW};
use std::ffi::{c_char, c_int, c_long, c_void, CStr, CString};

/// The only direction Squawk ever passes to SoapySDR.
const RX: c_int = 1;
const SOAPY_SDR_TIMEOUT: c_int = -1;
const SOAPY_SDR_OVERFLOW: c_int = -4;

#[repr(C)]
struct Kwargs { size: usize, keys: *mut *mut c_char, vals: *mut *mut c_char }
#[repr(C)]
#[derive(Clone, Copy)]
struct Range { minimum: f64, maximum: f64, step: f64 }

/// Where to look for SoapySDR: the standard install locations only. Development builds
/// also honour `SQUAWK_SOAPY_LIB` (release builds never load a library named by the environment).
fn candidates() -> Vec<String> {
    let mut v = vec![];
    if cfg!(debug_assertions) { if let Ok(p) = std::env::var("SQUAWK_SOAPY_LIB") { v.push(p); } }
    if cfg!(target_os = "macos") {
        for d in ["/opt/homebrew/lib", "/usr/local/lib"] { for n in ["libSoapySDR.0.9.dylib", "libSoapySDR.0.8.dylib", "libSoapySDR.dylib"] { v.push(format!("{d}/{n}")); } }
    } else {
        for n in ["libSoapySDR.so.0.8", "libSoapySDR.so.0.9", "libSoapySDR.so"] { v.push(n.to_string()); }
    }
    v
}

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum SoapyError {
    #[error("SoapySDR is not installed (macOS: brew install soapysdr soapyrtlsdr)")]
    NotInstalled,
    #[error("SoapySDR is missing a required function ({0})")]
    Incompatible(&'static str),
    #[error("the receiver could not be opened: {0}")]
    Open(String),
    #[error("the receiver rejected a setting: {0}")]
    Setting(String),
    #[error("the receiver stopped delivering samples: {0}")]
    Stream(String),
}

/// One receiver as SoapySDR describes it. The serial is kept only to reopen the same
/// device; it is never logged or stored by Squawk.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo { pub index: usize, pub driver: String, pub label: String, pub manufacturer: Option<String>, pub product: Option<String>, pub tuner: Option<String>,
    #[serde(skip)] pub args: Vec<(String, String)> }

pub struct Soapy { lib: Library, pub path: String }

/// Drivers put the serial number in `label` (e.g. "… :: <serial>"); Squawk never shows
/// it. Any field that contains the serial is dropped.
fn scrub(v: Option<String>, args: &[(String, String)]) -> Option<String> {
    let serial = args.iter().find(|(k, _)| k == "serial").map(|(_, v)| v.as_str()).filter(|s| !s.is_empty());
    v.filter(|v| !v.trim().is_empty() && serial.is_none_or(|s| !v.contains(s)))
}

/// A name for the UI built from manufacturer and product only.
pub fn display_label(manufacturer: Option<&str>, product: Option<&str>, driver: Option<&str>) -> String {
    let joined = [manufacturer, product].into_iter().flatten().collect::<Vec<_>>().join(" ");
    if !joined.is_empty() { joined } else { format!("{} receiver", driver.filter(|d| !d.is_empty()).unwrap_or("SDR")) }
}

macro_rules! sym { ($s:expr, $name:literal, $t:ty) => { unsafe { $s.lib.get::<$t>(concat!($name, "\0").as_bytes()).map_err(|_| SoapyError::Incompatible($name)) } }; }

type FnEnumerate = unsafe extern "C" fn(*const Kwargs, *mut usize) -> *mut Kwargs;
type FnListClear = unsafe extern "C" fn(*mut Kwargs, usize);
type FnMake = unsafe extern "C" fn(*const Kwargs) -> *mut c_void;
type FnUnmake = unsafe extern "C" fn(*mut c_void) -> c_int;
type FnSetDouble = unsafe extern "C" fn(*mut c_void, c_int, usize, f64) -> c_int;
type FnSetFreq = unsafe extern "C" fn(*mut c_void, c_int, usize, f64, *const Kwargs) -> c_int;
type FnSetGainMode = unsafe extern "C" fn(*mut c_void, c_int, usize, bool) -> c_int;
type FnGainRange = unsafe extern "C" fn(*const c_void, c_int, usize) -> Range;
type FnListRates = unsafe extern "C" fn(*const c_void, c_int, usize, *mut usize) -> *mut f64;
type FnFree = unsafe extern "C" fn(*mut c_void);
type FnSetup = unsafe extern "C" fn(*mut c_void, c_int, *const c_char, *const usize, usize, *const Kwargs) -> *mut c_void;
type FnActivate = unsafe extern "C" fn(*mut c_void, *mut c_void, c_int, i64, usize) -> c_int;
type FnDeactivate = unsafe extern "C" fn(*mut c_void, *mut c_void, c_int, i64) -> c_int;
type FnClose = unsafe extern "C" fn(*mut c_void, *mut c_void) -> c_int;
type FnRead = unsafe extern "C" fn(*mut c_void, *mut c_void, *const *mut c_void, usize, *mut c_int, *mut i64, c_long) -> c_int;
type FnLastError = unsafe extern "C" fn() -> *const c_char;

impl Soapy {
    pub fn load() -> Result<Soapy, SoapyError> {
        for p in candidates() {
            if let Ok(lib) = unsafe { Library::open(Some(&p), RTLD_NOW | RTLD_GLOBAL) } { return Ok(Soapy { lib, path: p }); }
        }
        Err(SoapyError::NotInstalled)
    }

    fn last_error(&self) -> String {
        sym!(self, "SoapySDRDevice_lastError", FnLastError).ok()
            .map(|f| unsafe { let p = f(); if p.is_null() { String::new() } else { CStr::from_ptr(p).to_string_lossy().chars().take(200).collect() } })
            .unwrap_or_default()
    }

    pub fn enumerate(&self) -> Result<Vec<DeviceInfo>, SoapyError> {
        let (en, clear) = (sym!(self, "SoapySDRDevice_enumerate", Symbol<FnEnumerate>)?, sym!(self, "SoapySDRKwargsList_clear", Symbol<FnListClear>)?);
        let mut n = 0usize;
        let list = unsafe { en(std::ptr::null(), &mut n) };
        let mut out = vec![];
        for i in 0..n {
            let k = unsafe { &*list.add(i) };
            let mut args = vec![];
            for j in 0..k.size {
                let (key, val) = unsafe { (CStr::from_ptr(*k.keys.add(j)).to_string_lossy().into_owned(), CStr::from_ptr(*k.vals.add(j)).to_string_lossy().into_owned()) };
                args.push((key, val));
            }
            let get = |name: &str| args.iter().find(|(k, _)| k == name).map(|(_, v)| v.chars().take(80).collect::<String>());
            let (manufacturer, product, tuner) = (scrub(get("manufacturer"), &args), scrub(get("product"), &args), scrub(get("tuner"), &args));
            out.push(DeviceInfo { index: i, driver: get("driver").unwrap_or_default(), label: display_label(manufacturer.as_deref(), product.as_deref(), get("driver").as_deref()),
                manufacturer, product, tuner, args: args.clone() });
        }
        if !list.is_null() { unsafe { clear(list, n) }; }
        Ok(out)
    }

    /// Opens a receiver and an RX stream of complex float samples.
    pub fn open(&self, dev: &DeviceInfo) -> Result<Receiver<'_>, SoapyError> {
        let make = sym!(self, "SoapySDRDevice_make", Symbol<FnMake>)?;
        // Identify the device by driver + serial (or label) only, as enumeration reported them.
        let pick: Vec<(String, String)> = dev.args.iter().filter(|(k, _)| matches!(k.as_str(), "driver" | "serial" | "label")).cloned().collect();
        let markup = pick.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(",");
        let from = sym!(self, "SoapySDRKwargs_fromString", Symbol<unsafe extern "C" fn(*const c_char) -> Kwargs>)?;
        let clear = sym!(self, "SoapySDRKwargs_clear", Symbol<unsafe extern "C" fn(*mut Kwargs)>)?;
        let c = CString::new(markup).map_err(|_| SoapyError::Open("bad device arguments".into()))?;
        let mut args = unsafe { from(c.as_ptr()) };
        let handle = unsafe { make(&args) };
        unsafe { clear(&mut args) };
        if handle.is_null() { return Err(SoapyError::Open(self.last_error())); }
        Ok(Receiver { soapy: self, dev: handle, stream: std::ptr::null_mut(), active: false })
    }
}

/// An open receiver. Dropping it deactivates and closes the stream and releases the device.
pub struct Receiver<'a> { soapy: &'a Soapy, dev: *mut c_void, stream: *mut c_void, active: bool }

pub enum ReadOutcome { Samples(usize), Overflow, Timeout }

impl<'a> Receiver<'a> {
    fn check(&self, rc: c_int, what: &str) -> Result<(), SoapyError> {
        if rc == 0 { Ok(()) } else { Err(SoapyError::Setting(format!("{what}: {}", self.soapy.last_error()))) }
    }
    pub fn set_sample_rate(&mut self, hz: f64) -> Result<(), SoapyError> { let f = sym!(self.soapy, "SoapySDRDevice_setSampleRate", Symbol<FnSetDouble>)?; self.check(unsafe { f(self.dev, RX, 0, hz) }, "sample rate") }
    pub fn set_frequency(&mut self, hz: f64) -> Result<(), SoapyError> { let f = sym!(self.soapy, "SoapySDRDevice_setFrequency", Symbol<FnSetFreq>)?; self.check(unsafe { f(self.dev, RX, 0, hz, std::ptr::null()) }, "frequency") }
    pub fn set_ppm(&mut self, ppm: f64) -> Result<(), SoapyError> {
        let f = sym!(self.soapy, "SoapySDRDevice_setFrequencyCorrection", Symbol<FnSetDouble>)?;
        self.check(unsafe { f(self.dev, RX, 0, ppm) }, "frequency correction")
    }
    pub fn set_gain(&mut self, gain_db: Option<f64>) -> Result<(), SoapyError> {
        let mode = sym!(self.soapy, "SoapySDRDevice_setGainMode", Symbol<FnSetGainMode>)?;
        match gain_db {
            None => self.check(unsafe { mode(self.dev, RX, 0, true) }, "automatic gain"),
            Some(g) => {
                self.check(unsafe { mode(self.dev, RX, 0, false) }, "manual gain")?;
                let f = sym!(self.soapy, "SoapySDRDevice_setGain", Symbol<FnSetDouble>)?;
                self.check(unsafe { f(self.dev, RX, 0, g) }, "gain")
            }
        }
    }
    pub fn gain_range(&self) -> Result<(f64, f64), SoapyError> { let f = sym!(self.soapy, "SoapySDRDevice_getGainRange", Symbol<FnGainRange>)?; let r = unsafe { f(self.dev, RX, 0) }; Ok((r.minimum, r.maximum)) }
    pub fn sample_rates(&self) -> Result<Vec<f64>, SoapyError> {
        let (f, free) = (sym!(self.soapy, "SoapySDRDevice_listSampleRates", Symbol<FnListRates>)?, sym!(self.soapy, "SoapySDR_free", Symbol<FnFree>)?);
        let mut n = 0usize;
        let p = unsafe { f(self.dev, RX, 0, &mut n) };
        if p.is_null() { return Ok(vec![]); }
        let v = unsafe { std::slice::from_raw_parts(p, n).to_vec() };
        unsafe { free(p as *mut c_void) };
        Ok(v)
    }
    /// Sets up and starts the RX stream (complex float 32).
    pub fn start(&mut self) -> Result<(), SoapyError> {
        let setup = sym!(self.soapy, "SoapySDRDevice_setupStream", Symbol<FnSetup>)?;
        let fmt = CString::new("CF32").expect("static");
        let ch = [0usize];
        let s = unsafe { setup(self.dev, RX, fmt.as_ptr(), ch.as_ptr(), 1, std::ptr::null()) };
        if s.is_null() { return Err(SoapyError::Stream(self.soapy.last_error())); }
        self.stream = s;
        let act = sym!(self.soapy, "SoapySDRDevice_activateStream", Symbol<FnActivate>)?;
        let rc = unsafe { act(self.dev, self.stream, 0, 0, 0) };
        if rc != 0 { return Err(SoapyError::Stream(format!("activate: {}", self.soapy.last_error()))); }
        self.active = true;
        Ok(())
    }
    /// Reads up to `buf.len()` samples, waiting at most `timeout_us`.
    pub fn read(&mut self, buf: &mut [rustfft::num_complex::Complex32], timeout_us: i64) -> Result<ReadOutcome, SoapyError> {
        let f = sym!(self.soapy, "SoapySDRDevice_readStream", Symbol<FnRead>)?;
        let (mut flags, mut t) = (0, 0i64);
        let ptrs = [buf.as_mut_ptr() as *mut c_void];
        let n = unsafe { f(self.dev, self.stream, ptrs.as_ptr(), buf.len(), &mut flags, &mut t, timeout_us as c_long) };
        match n {
            n if n > 0 => Ok(ReadOutcome::Samples(n as usize)),
            SOAPY_SDR_OVERFLOW => Ok(ReadOutcome::Overflow),
            SOAPY_SDR_TIMEOUT | 0 => Ok(ReadOutcome::Timeout),
            other => Err(SoapyError::Stream(format!("read error {other}: {}", self.soapy.last_error()))),
        }
    }
}

impl Drop for Receiver<'_> {
    fn drop(&mut self) {
        unsafe {
            if !self.stream.is_null() {
                if self.active { if let Ok(f) = self.soapy.lib.get::<FnDeactivate>(b"SoapySDRDevice_deactivateStream\0") { f(self.dev, self.stream, 0, 0); } }
                if let Ok(f) = self.soapy.lib.get::<FnClose>(b"SoapySDRDevice_closeStream\0") { f(self.dev, self.stream); }
            }
            if let Ok(f) = self.soapy.lib.get::<FnUnmake>(b"SoapySDRDevice_unmake\0") { f(self.dev); }
        }
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn device_names_never_carry_the_serial_number() {
        let args = vec![("driver".to_string(), "rtlsdr".to_string()), ("serial".to_string(), "00004242".to_string()), ("label".to_string(), "Generic RTL2832U :: 00004242".to_string())];
        assert_eq!(super::scrub(Some("RTLSDRBlog".into()), &args).as_deref(), Some("RTLSDRBlog"));
        assert_eq!(super::scrub(Some("Blog V4 SN 00004242".into()), &args), None);
        assert_eq!(super::display_label(Some("RTLSDRBlog"), Some("Blog V4"), Some("rtlsdr")), "RTLSDRBlog Blog V4");
        assert_eq!(super::display_label(None, None, Some("rtlsdr")), "rtlsdr receiver");
    }

    #[test]
    fn this_binding_can_only_receive() {
        let src = include_str!("soapy.rs");
        // Production code only, without comments (the module docs name what is banned).
        let code: String = src.split("#[cfg(test)]").next().unwrap().lines().filter(|l| !l.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
        for banned in ["writeSetting", "SOAPY_SDR_TX", "writeStream", "_TX", "biastee", "direct_samp", "writeRegister", "writeI2C", "writeSensor", "rtl_eeprom"] {
            assert!(!code.contains(banned), "soapy.rs must not reference {banned}");
        }
        assert_eq!(code.matches("const RX: c_int = 1;").count(), 1);
        // Every direction argument passed to SoapySDR is the RX constant.
        for line in code.lines().filter(|l| l.contains("(self.dev, ") && !l.contains("fn ")) { assert!(line.contains("RX") || line.contains("self.stream"), "{line}"); }
    }
}
