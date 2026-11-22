//! SoapySDR loading is implemented for macOS and Linux; elsewhere receivers are reported
//! as not installed and only the simulated receiver is available.

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum SoapyError {
    #[error("hardware receivers are not supported on this platform yet")]
    NotInstalled,
    #[error("unsupported")]
    Incompatible(&'static str),
    #[error("{0}")]
    Open(String),
    #[error("{0}")]
    Setting(String),
    #[error("{0}")]
    Stream(String),
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo { pub index: usize, pub driver: String, pub label: String, pub manufacturer: Option<String>, pub product: Option<String>, pub tuner: Option<String>,
    #[serde(skip)] pub args: Vec<(String, String)> }

pub struct Soapy { pub path: String }
pub fn display_label(manufacturer: Option<&str>, product: Option<&str>, driver: Option<&str>) -> String {
    let joined = [manufacturer, product].into_iter().flatten().collect::<Vec<_>>().join(" ");
    if !joined.is_empty() { joined } else { format!("{} receiver", driver.unwrap_or("SDR")) }
}
pub struct Receiver<'a> { _p: std::marker::PhantomData<&'a ()> }
pub enum ReadOutcome { Samples(usize), Overflow, Timeout }

impl Soapy {
    pub fn load() -> Result<Soapy, SoapyError> { Err(SoapyError::NotInstalled) }
    pub fn enumerate(&self) -> Result<Vec<DeviceInfo>, SoapyError> { Ok(vec![]) }
    pub fn open(&self, _dev: &DeviceInfo) -> Result<Receiver<'_>, SoapyError> { Err(SoapyError::NotInstalled) }
}
impl<'a> Receiver<'a> {
    pub fn set_sample_rate(&mut self, _hz: f64) -> Result<(), SoapyError> { Err(SoapyError::NotInstalled) }
    pub fn set_frequency(&mut self, _hz: f64) -> Result<(), SoapyError> { Err(SoapyError::NotInstalled) }
    pub fn set_ppm(&mut self, _ppm: f64) -> Result<(), SoapyError> { Err(SoapyError::NotInstalled) }
    pub fn set_gain(&mut self, _gain_db: Option<f64>) -> Result<(), SoapyError> { Err(SoapyError::NotInstalled) }
    pub fn gain_range(&self) -> Result<(f64, f64), SoapyError> { Err(SoapyError::NotInstalled) }
    pub fn start(&mut self) -> Result<(), SoapyError> { Err(SoapyError::NotInstalled) }
    pub fn read(&mut self, _buf: &mut [rustfft::num_complex::Complex32], _timeout_us: i64) -> Result<ReadOutcome, SoapyError> { Err(SoapyError::NotInstalled) }
}
