//! The assistant's only documentation source: a small, local, curated glossary with
//! fixed provenance. `explain_setting` can only return these entries (the topic is an
//! enum in the action schema), so the model cannot cite a source Squawk did not give it.
//! Entries are deliberately jurisdiction-neutral: Squawk does not give legal advice.

use serde::Serialize;

pub const SOURCE: &str = "Squawk glossary (local, bundled with this build)";

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry { pub topic: &'static str, pub title: &'static str, pub text: &'static str }

pub const ENTRIES: &[Entry] = &[
    Entry { topic: "ctcss", title: "CTCSS tone", text: "A continuous sub-audible tone (67.0 to 254.1 Hz, 50 standard values) sent with an analog FM signal. As a receive tone, the radio stays silent unless the tone is present. As a transmit tone, it is what many repeaters require for access. It does not make a conversation private." },
    Entry { topic: "dcs", title: "DCS code", text: "Digital-Coded Squelch: a sub-audible digital code (for example 023) used like a CTCSS tone on analog FM. Codes can be normal (N) or inverted (I); both ends must match." },
    Entry { topic: "rx-only", title: "Receive-only channel", text: "A channel with no transmit frequency. The radio listens but will not transmit on it. Weather, marine, aviation and other non-amateur channels are always receive-only; amateur channels can be too (Settings, Channels)." },
    Entry { topic: "tx-frequency", title: "Transmit frequency", text: "Where a channel transmits. New amateur channels transmit on the same frequency (simplex) or on a repeater's input as its list gives it, when the user's setting allows; Squawk never guesses an offset, and the assistant never sends transmit values itself. Whether you may transmit depends on your licence." },
    Entry { topic: "offset", title: "Repeater offset", text: "The difference between a repeater's output (what you receive) and its input (what you transmit to). Offsets vary by band and region and by repeater; Squawk does not assume one." },
    Entry { topic: "simplex", title: "Simplex", text: "Transmitting and receiving on the same frequency, without a repeater." },
    Entry { topic: "color-code", title: "DMR colour code", text: "A number from 0 to 15 that a DMR repeater or channel uses to accept only matching transmissions, similar in purpose to a CTCSS tone. It must match the repeater." },
    Entry { topic: "time-slot", title: "DMR time slot", text: "DMR Tier II splits one frequency into two time slots (1 and 2). A talkgroup is carried on a specific slot of a specific repeater." },
    Entry { topic: "talkgroup", title: "Talkgroup", text: "A DMR group call identified by a number. The channel's contact is the talkgroup you transmit to; an RX group list decides which talkgroups you hear." },
    Entry { topic: "rx-group-list", title: "RX group list", text: "A list of DMR contacts (talkgroups) a channel listens to. Calls to talkgroups not in the list are not heard on that channel." },
    Entry { topic: "all-call", title: "All call", text: "A DMR call to every radio on the channel, using the reserved ID 16777215." },
    Entry { topic: "admit", title: "Admit criteria", text: "When a DMR radio may start transmitting on a channel: always, only when the channel is free, or only when the channel is free or carries the matching colour code." },
    Entry { topic: "radio-id", title: "Radio ID", text: "Your own DMR ID, issued to you by a DMR ID registry. It is personal data; Squawk keeps it local and never logs it." },
    Entry { topic: "zone", title: "Zone", text: "A named group of channels, used to organise a radio's channels into banks." },
    Entry { topic: "zone-b", title: "Zone list B", text: "Some dual-watch radios (for example AnyTone) keep a second channel list per zone. Radios without dual watch ignore it." },
    Entry { topic: "scan-skip", title: "Scan skip", text: "A channel marked to be skipped when the radio scans. DMR codeplugs from QDMR use scan lists instead and ignore this setting." },
    Entry { topic: "codeplug", title: "Codeplug", text: "A radio's complete configuration: channels, contacts, zones and settings, read from or written to the radio as one image." },
    Entry { topic: "backup", title: "Backup", text: "Squawk stores every image read from a radio or imported from a file unchanged and checksummed, before anything is decoded or edited. Backups cannot be modified or deleted from within Squawk." },
    Entry { topic: "write-plan", title: "Write plan", text: "A preview of exactly what would change on the radio, verified independently. Writing needs your typed approval, and is disabled in this build. The assistant cannot create, approve or execute a write." },
    Entry { topic: "mesh-groups", title: "Meshtastic groups", text: "A group is a Meshtastic channel: a name and a key. A node has eight slots: slot 0 is the primary channel and slots 1 to 7 are extra groups. All groups on a node share the radio-wide settings (region, modem preset, frequency slot), and everyone in a group needs the same ones. There is no member list: anyone with the key can read and post, and a key cannot be taken back once shared." },
    Entry { topic: "mesh-privacy", title: "Private and public groups", text: "A private group uses a secret key that only people with its invite have. A public group uses Meshtastic's well-known default key, so anyone with a Meshtastic radio nearby can read it; the default primary channel is public. Direct messages between nodes that have shared keys are encrypted for that person only." },
    Entry { topic: "mesh-delivery", title: "Message delivery on Meshtastic", text: "Messages travel hop by hop. Sending means your node has it. Relayed (or delivered to the mesh, for groups) means another node was heard passing it on. Delivered means the recipient's node acknowledged it; confirmed by their key means that acknowledgement was encrypted by their node. Failed means the mesh reported a problem, such as no route or no acknowledgement after several tries. There are no read receipts and no online status; last heard is when a radio was last heard." },
    Entry { topic: "licensing", title: "Licensing", text: "Whether you may transmit on a frequency depends on your licence, your country's rules and the equipment. Squawk does not give legal advice and cannot tell you that transmitting is permitted. Check your regulator's rules." },
];

pub fn lookup(topic: &str) -> Option<&'static Entry> { ENTRIES.iter().find(|e| e.topic == topic) }

#[cfg(test)]
mod tests {
    #[test]
    fn glossary_topics_match_the_action_schema_exactly() {
        let schema: serde_json::Value = serde_json::from_str(include_str!("../../../schemas/agent-action-v3.schema.json")).unwrap();
        let variants = schema["properties"]["action"]["oneOf"].as_array().unwrap();
        let explain = variants.iter().find(|v| v["properties"]["tool"]["const"] == "explain_setting").unwrap();
        let topics: Vec<&str> = explain["properties"]["args"]["properties"]["topic"]["enum"].as_array().unwrap().iter().map(|t| t.as_str().unwrap()).collect();
        assert_eq!(topics, super::ENTRIES.iter().map(|e| e.topic).collect::<Vec<_>>());
        assert!(super::ENTRIES.iter().all(|e| !e.text.contains("http")), "no external links in the glossary");
    }
}
