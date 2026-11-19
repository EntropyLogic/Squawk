# Licensing and attribution inventory (review before shipping)

Squawk's **new original starter code** is licensed GPL-3.0-only, including source under `src/`, `src-tauri/`, adapters' initial code and docs, unless individually noted. The Squawk parrot logo is separately created project artwork; do not assume GPL on third-party branding.

| Reference | Repository | Preliminary license from upstream | Intended integration |
|---|---|---|---|
| CHIRP | https://github.com/kk7ds/chirp | GPL-3.0 family; inspect per-file headers | Python adapter, not bundled yet |
| QDMR | https://github.com/hmatuschek/qdmr | GPL-3.0-or-later | DMR CLI or library, not bundled yet |
| SDR++ | https://github.com/AlexandreRouma/SDRPlusPlus | GPL-3.0 (and some subcomponent licenses) | SDR spike; not bundled yet |
| dmrconfig | https://github.com/OpenRTX/dmrconfig | BSD-3-Clause | Alternative DMR driver research |
| SoapySDR | https://github.com/pothosware/SoapySDR | Boost Software License 1.0 | SDR hardware abstraction |
| OpenRTX | https://github.com/OpenRTX/OpenRTX | GPLv3 plus third-party components | Future research only |
| Ollama | https://github.com/ollama/ollama | Check license at pinned revision | Optional local service; model licenses separately |

**Must-do audit before combining source or distributing integrated binaries:** pin exact versions; inspect all component sublicenses, plugin/module dependencies, trademarks, required notices, source publication, installation information if applicable, and any transitive or codec patent issues. Separate processes are not a magic license exemption; consult qualified legal guidance when needed.

Code contributors should receive appropriate credit. Preserve upstream attribution and do not claim third-party code or their device implementations as wholly original Squawk work.
