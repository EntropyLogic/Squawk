//! Squawk Messages storage (migration 0007, ADR-009): the nodes Squawk has connected to, their
//! node databases and channel summaries (never keys), conversations, messages and drafts.
//!
//! Delivery states only move forward, following what the mesh reports (see `advance`). An
//! incoming packet heard twice is stored once (sender + packet id).

use super::{Store, StoreError};
use crate::util::{now_rfc3339, sha256_hex};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU64, Ordering};

pub const BROADCAST: i64 = 0xFFFF_FFFF;

fn new_id(prefix: &str) -> String {
    static N: AtomicU64 = AtomicU64::new(0);
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    format!("{prefix}-{}", &sha256_hex(format!("{t}:{}:{}", N.fetch_add(1, Ordering::Relaxed), std::process::id()).as_bytes())[..16])
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshIdentity {
    pub num: i64,
    pub id: String,
    pub long_name: Option<String>,
    pub short_name: Option<String>,
    pub hw_model: Option<String>,
    pub firmware: Option<String>,
    #[serde(default)]
    pub simulated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshNode {
    pub num: i64,
    pub id: String,
    pub long_name: Option<String>,
    pub short_name: Option<String>,
    pub hw_model: Option<String>,
    pub last_heard: Option<i64>,
    pub snr: Option<f64>,
    pub hops_away: Option<i64>,
    #[serde(default)]
    pub has_public_key: bool,
    /// The user's own name for this node (local only).
    #[serde(default)]
    pub alias: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshChannel {
    pub index: i64,
    pub role: String,
    pub name: String,
    /// public (default key), private (custom key) or unencrypted; null for an empty slot.
    pub privacy: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub device_id: String,
    pub kind: String,
    pub peer_num: Option<i64>,
    pub channel_index: Option<i64>,
    pub channel_name: Option<String>,
    pub title: String,
    pub subtitle: Option<String>,
    /// For groups: the channel's privacy now (null if the slot no longer holds this group).
    pub privacy: Option<String>,
    pub last_text: Option<String>,
    pub last_direction: Option<String>,
    pub last_at: Option<String>,
    pub unread: i64,
    pub draft: Option<String>,
    /// For people: when their node was last heard (unix seconds), never "online".
    pub last_heard: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub conversation_id: String,
    pub direction: String,
    pub packet_id: Option<i64>,
    pub from_num: i64,
    pub to_num: i64,
    pub channel_index: i64,
    pub text: String,
    pub created_at: String,
    pub rx_time: Option<i64>,
    pub status: String,
    pub status_detail: Option<String>,
    pub proof: Option<String>,
    pub hops: Option<i64>,
    pub snr: Option<f64>,
    pub via_mqtt: bool,
    pub attempts: i64,
}

pub struct Incoming<'a> {
    pub packet_id: Option<i64>,
    pub from: i64,
    pub to: i64,
    pub channel: i64,
    pub text: &'a str,
    pub rx_time: Option<i64>,
    pub hops: Option<i64>,
    pub snr: Option<f64>,
    pub via_mqtt: bool,
}

/// A message the user sends (or saves to send later).
pub struct Outgoing<'a> { pub from: i64, pub to: i64, pub channel: i64, pub text: &'a str, pub status: &'a str }

/// Where a conversation's messages go.
pub struct ConversationTarget { pub device: String, pub kind: String, pub peer: Option<i64>, pub index: Option<i64>, pub name: Option<String> }

/// What the mesh reported about one of our packets.
#[derive(Debug, Clone, PartialEq)]
pub enum Report {
    /// A routing acknowledgement. `implicit`: our own node heard a neighbour relay it.
    Ack { from: i64, implicit: bool, error: String, pki: bool },
    /// The node went away before answering.
    Disconnected,
}

/// The next state for an outgoing message given a report, or None to leave it. States only
/// move forward; a late error never overrides a delivery.
pub fn advance(status: &str, to: i64, report: &Report) -> Option<(&'static str, Option<String>, Option<&'static str>)> {
    let done = status == "delivered";
    match report {
        Report::Disconnected => (status == "sending").then_some(("unconfirmed", Some("No answer from the mesh before the node disconnected.".into()), None)),
        Report::Ack { error, .. } if error != "NONE" => (!done && status != "failed").then(|| ("failed", Some(failure_text(error, to == BROADCAST)), None)),
        Report::Ack { implicit: true, .. } => match (status, to == BROADCAST) {
            ("sending" | "unconfirmed", true) => Some(("mesh", None, None)),
            ("sending" | "unconfirmed", false) => Some(("relayed", None, None)),
            _ => None,
        },
        Report::Ack { from, pki, .. } => (!done && (*from == to || to == BROADCAST)).then_some(("delivered", None, if *pki { Some("pki") } else { None })),
    }
}

/// The name to show for a node: the user's alias, else its long or short name, else its id.
pub fn display_name(n: &MeshNode) -> String { n.alias.clone().or_else(|| n.long_name.clone()).or_else(|| n.short_name.clone()).unwrap_or_else(|| n.id.clone()) }

/// Routing errors in plain words (what happened, not what to feel). A group message (broadcast)
/// has no single recipient: "no acknowledgement" means no other node was heard passing it on.
pub fn failure_text(error: &str, broadcast: bool) -> String {
    match error {
        "MAX_RETRANSMIT" | "TIMEOUT" | "NO_RESPONSE" if broadcast => "Sent several times; no other node was heard passing it on.".into(),
        "NO_ROUTE" => "No route to that node.".into(),
        "GOT_NAK" => "A node on the way refused it.".into(),
        "TIMEOUT" | "NO_RESPONSE" => "No answer from the mesh in time.".into(),
        "MAX_RETRANSMIT" => "Sent several times; the recipient never confirmed it.".into(),
        "NO_CHANNEL" => "The recipient's node does not have this group.".into(),
        "TOO_LARGE" => "The message is too long for one packet.".into(),
        "DUTY_CYCLE_LIMIT" => "The radio reached its airtime limit for now; try again later.".into(),
        "RATE_LIMIT_EXCEEDED" => "Sending too fast; wait a moment and retry.".into(),
        "PKI_FAILED" | "PKI_UNKNOWN_PUBKEY" | "PKI_SEND_FAIL_PUBLIC_KEY" => "Could not encrypt it for that node (its key is unknown or changed).".into(),
        "NO_INTERFACE" => "The node has no radio interface ready.".into(),
        "NOT_AUTHORIZED" | "ADMIN_BAD_SESSION_KEY" | "ADMIN_PUBLIC_KEY_UNAUTHORIZED" => "The node refused it (not authorized).".into(),
        "BAD_REQUEST" => "The node rejected the packet.".into(),
        other => format!("The mesh reported {}.", other.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_').take(40).collect::<String>()),
    }
}

impl Store {
    pub fn mesh_upsert_device(&mut self, me: &MeshIdentity, transport: &str) -> Result<(), StoreError> {
        let now = now_rfc3339();
        self.conn.execute(
            "INSERT INTO mesh_devices (id, node_num, long_name, short_name, hw_model, firmware, transport, first_seen, last_connected)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
             ON CONFLICT(id) DO UPDATE SET node_num = ?2, long_name = ?3, short_name = ?4, hw_model = ?5, firmware = ?6, transport = ?7, last_connected = ?8",
            params![me.id, me.num, me.long_name, me.short_name, me.hw_model, me.firmware, transport, now])?;
        Ok(())
    }

    pub fn mesh_replace_channels(&mut self, device: &str, channels: &[MeshChannel]) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM mesh_channels WHERE device_id = ?1", params![device])?;
        for c in channels {
            tx.execute("INSERT INTO mesh_channels (device_id, idx, role, name, privacy) VALUES (?1, ?2, ?3, ?4, ?5)", params![device, c.index, c.role, c.name, c.privacy])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn mesh_channels(&self, device: &str) -> Result<Vec<MeshChannel>, StoreError> {
        let mut st = self.conn.prepare("SELECT idx, role, name, privacy FROM mesh_channels WHERE device_id = ?1 ORDER BY idx")?;
        let rows = st.query_map(params![device], |r| Ok(MeshChannel { index: r.get(0)?, role: r.get(1)?, name: r.get(2)?, privacy: r.get(3)? }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Node database entries; keeps the user's aliases.
    pub fn mesh_upsert_nodes(&mut self, device: &str, nodes: &[MeshNode]) -> Result<(), StoreError> {
        let tx = self.conn.transaction()?;
        for n in nodes {
            tx.execute(
                "INSERT INTO mesh_nodes (device_id, node_num, long_name, short_name, hw_model, last_heard, snr, hops_away, has_public_key) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(device_id, node_num) DO UPDATE SET long_name = COALESCE(?3, long_name), short_name = COALESCE(?4, short_name), hw_model = COALESCE(?5, hw_model),
                   last_heard = MAX(COALESCE(?6, 0), COALESCE(last_heard, 0)), snr = COALESCE(?7, snr), hops_away = COALESCE(?8, hops_away), has_public_key = ?9",
                params![device, n.num, n.long_name, n.short_name, n.hw_model, n.last_heard, n.snr, n.hops_away, n.has_public_key])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn mesh_nodes(&self, device: &str) -> Result<Vec<MeshNode>, StoreError> {
        // The device's own node is never listed as a contact.
        let mut st = self.conn.prepare("SELECT node_num, long_name, short_name, hw_model, last_heard, snr, hops_away, has_public_key, alias FROM mesh_nodes
            WHERE device_id = ?1 AND node_num <> (SELECT node_num FROM mesh_devices WHERE id = ?1) ORDER BY COALESCE(last_heard, 0) DESC")?;
        let rows = st.query_map(params![device], |r| {
            let num: i64 = r.get(0)?;
            Ok(MeshNode { num, id: format!("!{:08x}", num & 0xFFFF_FFFF), long_name: r.get(1)?, short_name: r.get(2)?, hw_model: r.get(3)?, last_heard: r.get(4)?,
                snr: r.get(5)?, hops_away: r.get(6)?, has_public_key: r.get::<_, i64>(7)? != 0, alias: r.get(8)? })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn mesh_set_alias(&mut self, device: &str, num: i64, alias: Option<&str>) -> Result<(), StoreError> {
        let alias = alias.map(str::trim).filter(|a| !a.is_empty()).map(|a| a.chars().filter(|c| !c.is_control()).take(40).collect::<String>());
        let n = self.conn.execute("UPDATE mesh_nodes SET alias = ?3 WHERE device_id = ?1 AND node_num = ?2", params![device, num, alias])?;
        if n == 0 { return Err(StoreError::NotFound(format!("node {num}"))); }
        Ok(())
    }

    pub fn mesh_direct_conversation(&mut self, device: &str, peer: i64) -> Result<String, StoreError> {
        if let Some(id) = self.conn.query_row("SELECT id FROM mesh_conversations WHERE device_id = ?1 AND kind = 'direct' AND peer_num = ?2", params![device, peer], |r| r.get(0)).optional()? {
            return Ok(id);
        }
        let id = new_id("cv");
        self.conn.execute("INSERT INTO mesh_conversations (id, device_id, kind, peer_num) VALUES (?1, ?2, 'direct', ?3)", params![id, device, peer])?;
        Ok(id)
    }

    // ---- teams (ADR-010) -----------------------------------------------------------------

    /// Records a team kit's description (no keys: those stay in the kit file).
    pub fn mesh_team_insert(&mut self, file: &str, name: &str, summary: &serde_json::Value) -> Result<(), StoreError> {
        self.conn.execute("INSERT INTO mesh_teams (file, name, summary_json, created_at) VALUES (?1, ?2, ?3, ?4)", params![file, name, summary.to_string(), now_rfc3339()])?;
        Ok(())
    }

    /// Teams, newest first: (file, name, summary, created_at).
    pub fn mesh_teams(&self) -> Result<Vec<(String, String, serde_json::Value, String)>, StoreError> {
        let mut st = self.conn.prepare("SELECT file, name, summary_json, created_at FROM mesh_teams ORDER BY created_at DESC, file")?;
        let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))?;
        let mut out = vec![];
        for row in rows {
            let (file, name, summary, at) = row?;
            out.push((file, name, serde_json::from_str(&summary).unwrap_or(serde_json::Value::Null), at));
        }
        Ok(out)
    }

    pub fn mesh_team_delete(&mut self, file: &str) -> Result<bool, StoreError> {
        Ok(self.conn.execute("DELETE FROM mesh_teams WHERE file = ?1", params![file])? > 0)
    }

    /// A radio set up from a team (again: the latest result counts).
    pub fn mesh_team_member_upsert(&mut self, file: &str, device: &str, long_name: &str, short_name: &str, verified: bool) -> Result<(), StoreError> {
        self.conn.execute("INSERT INTO mesh_team_members (team_file, device_id, long_name, short_name, set_up_at, verified) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
            ON CONFLICT (team_file, device_id) DO UPDATE SET long_name = excluded.long_name, short_name = excluded.short_name, set_up_at = excluded.set_up_at, verified = excluded.verified",
            params![file, device, long_name, short_name, now_rfc3339(), verified as i64])?;
        Ok(())
    }

    /// The radios set up from a team: (device, long name, short name, set up at, verified), in setup order.
    #[allow(clippy::type_complexity)]
    pub fn mesh_team_members(&self, file: &str) -> Result<Vec<(String, String, String, String, bool)>, StoreError> {
        let mut st = self.conn.prepare("SELECT device_id, long_name, short_name, set_up_at, verified FROM mesh_team_members WHERE team_file = ?1 ORDER BY set_up_at, device_id")?;
        let rows = st.query_map(params![file], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get::<_, i64>(4)? != 0)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// After a settings change moved a group to another slot (same name), its conversation
    /// follows it, so the history stays with the group. Only when the name is in exactly one
    /// slot now and that slot has no conversation of its own yet.
    pub fn mesh_follow_moved_groups(&mut self, device: &str, channels: &[MeshChannel]) -> Result<usize, StoreError> {
        let convs: Vec<(String, i64, String)> = {
            let mut st = self.conn.prepare("SELECT id, channel_index, channel_name FROM mesh_conversations WHERE device_id = ?1 AND kind = 'group'")?;
            let rows = st.query_map(params![device], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            rows.collect::<Result<_, _>>()?
        };
        let live = |i: i64, n: &str| channels.iter().any(|c| c.role != "DISABLED" && c.index == i && c.name == n);
        let mut moved = 0;
        for (id, index, name) in &convs {
            if live(*index, name) { continue; }
            let slots: Vec<i64> = channels.iter().filter(|c| c.role != "DISABLED" && &c.name == name).map(|c| c.index).collect();
            let [to] = slots[..] else { continue };
            if convs.iter().any(|(_, i, n)| *i == to && n == name) { continue; }
            moved += self.conn.execute("UPDATE mesh_conversations SET channel_index = ?2 WHERE id = ?1", params![id, to])?;
        }
        Ok(moved)
    }

    pub fn mesh_group_conversation(&mut self, device: &str, index: i64, name: &str) -> Result<String, StoreError> {
        if let Some(id) = self.conn.query_row("SELECT id FROM mesh_conversations WHERE device_id = ?1 AND kind = 'group' AND channel_index = ?2 AND channel_name = ?3", params![device, index, name], |r| r.get(0)).optional()? {
            return Ok(id);
        }
        let id = new_id("cv");
        self.conn.execute("INSERT INTO mesh_conversations (id, device_id, kind, channel_index, channel_name) VALUES (?1, ?2, 'group', ?3, ?4)", params![id, device, index, name])?;
        Ok(id)
    }

    /// Stores an incoming text; None if this packet was already stored (heard twice).
    pub fn mesh_insert_incoming(&mut self, device: &str, conversation: &str, m: &Incoming) -> Result<Option<Message>, StoreError> {
        let id = new_id("msg");
        let now = now_rfc3339();
        let text: String = m.text.chars().take(1000).collect();
        if text.is_empty() { return Ok(None); }
        let n = self.conn.execute(
            "INSERT OR IGNORE INTO mesh_messages (id, conversation_id, device_id, direction, packet_id, from_num, to_num, channel_index, text, created_at, rx_time, status, hops, snr, via_mqtt)
             VALUES (?1, ?2, ?3, 'in', ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'received', ?11, ?12, ?13)",
            params![id, conversation, device, m.packet_id, m.from, m.to, m.channel, text, now, m.rx_time, m.hops, m.snr, m.via_mqtt])?;
        if n == 0 { return Ok(None); }
        self.conn.execute("UPDATE mesh_conversations SET last_at = ?2, unread = unread + 1 WHERE id = ?1", params![conversation, now])?;
        self.mesh_message(&id)
    }

    /// A message the user is sending (status 'sending') or saved to send later ('queued').
    pub fn mesh_insert_outgoing(&mut self, device: &str, conversation: &str, m: &Outgoing) -> Result<Message, StoreError> {
        let (from, to, channel, text, status) = (m.from, m.to, m.channel, m.text, m.status);
        let id = new_id("msg");
        let now = now_rfc3339();
        self.conn.execute(
            "INSERT INTO mesh_messages (id, conversation_id, device_id, direction, from_num, to_num, channel_index, text, created_at, status, attempts)
             VALUES (?1, ?2, ?3, 'out', ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![id, conversation, device, from, to, channel, text, now, status, if status == "sending" { 1 } else { 0 }])?;
        self.conn.execute("UPDATE mesh_conversations SET last_at = ?2, draft = NULL WHERE id = ?1", params![conversation, now])?;
        Ok(self.mesh_message(&id)?.expect("just inserted"))
    }

    pub fn mesh_message(&self, id: &str) -> Result<Option<Message>, StoreError> {
        Ok(self.conn.query_row(&format!("{MSG_SELECT} WHERE id = ?1"), params![id], message_row).optional()?)
    }

    pub fn mesh_messages(&self, conversation: &str, limit: i64) -> Result<Vec<Message>, StoreError> {
        let inner = MSG_SELECT.replace(" FROM mesh_messages", ", rowid AS rn FROM mesh_messages");
        let mut st = self.conn.prepare(&format!("SELECT * FROM ({inner} WHERE conversation_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2) ORDER BY created_at, rn"))?;
        let rows = st.query_map(params![conversation, limit.clamp(1, 2000)], message_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// The packet id the node gave a message we sent (or re-sent).
    pub fn mesh_set_sent(&mut self, id: &str, packet_id: i64) -> Result<(), StoreError> {
        self.conn.execute("UPDATE mesh_messages SET packet_id = ?2 WHERE id = ?1 AND direction = 'out'", params![id, packet_id])?;
        Ok(())
    }

    /// Marks a message as failed before it reached the node (e.g. the node refused the request).
    pub fn mesh_set_failed(&mut self, id: &str, detail: &str) -> Result<(), StoreError> {
        self.conn.execute("UPDATE mesh_messages SET status = 'failed', status_detail = ?2 WHERE id = ?1 AND direction = 'out'", params![id, detail])?;
        Ok(())
    }

    /// Applies what the mesh said about one of our packets. Returns the message if it changed.
    pub fn mesh_report(&mut self, device: &str, packet_id: i64, report: &Report) -> Result<Option<Message>, StoreError> {
        let row: Option<(String, String, i64)> = self.conn.query_row(
            "SELECT id, status, to_num FROM mesh_messages WHERE device_id = ?1 AND packet_id = ?2 AND direction = 'out'", params![device, packet_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?;
        let Some((id, status, to)) = row else { return Ok(None) };
        let Some((next, detail, proof)) = advance(&status, to, report) else { return Ok(None) };
        self.conn.execute("UPDATE mesh_messages SET status = ?2, status_detail = ?3, proof = COALESCE(?4, proof) WHERE id = ?1", params![id, next, detail, proof])?;
        self.mesh_message(&id)
    }

    /// The node went away: anything still "sending" is now "unconfirmed".
    pub fn mesh_disconnected(&mut self, device: &str) -> Result<Vec<Message>, StoreError> {
        let ids: Vec<String> = {
            let mut st = self.conn.prepare("SELECT id FROM mesh_messages WHERE device_id = ?1 AND direction = 'out' AND status = 'sending'")?;
            let rows = st.query_map(params![device], |r| r.get(0))?;
            rows.collect::<Result<_, _>>()?
        };
        let mut out = vec![];
        for id in ids {
            self.conn.execute("UPDATE mesh_messages SET status = 'unconfirmed', status_detail = ?2 WHERE id = ?1", params![id, "No answer from the mesh before the node disconnected."])?;
            if let Some(m) = self.mesh_message(&id)? { out.push(m); }
        }
        Ok(out)
    }

    /// The user pressed Retry (or Send on a queued message): back to 'sending', one more attempt.
    pub fn mesh_resend(&mut self, id: &str) -> Result<Message, StoreError> {
        let n = self.conn.execute(
            "UPDATE mesh_messages SET status = 'sending', status_detail = NULL, proof = NULL, packet_id = NULL, attempts = attempts + 1
             WHERE id = ?1 AND direction = 'out' AND status IN ('failed', 'unconfirmed', 'queued')", params![id])?;
        if n == 0 { return Err(StoreError::NotFound(format!("a failed, unconfirmed or queued message {id}"))); }
        Ok(self.mesh_message(id)?.expect("exists"))
    }

    pub fn mesh_queued(&self, device: &str) -> Result<Vec<Message>, StoreError> {
        let mut st = self.conn.prepare(&format!("{MSG_SELECT} WHERE device_id = ?1 AND direction = 'out' AND status = 'queued' ORDER BY created_at"))?;
        let rows = st.query_map(params![device], message_row)?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn mesh_mark_read(&mut self, conversation: &str) -> Result<(), StoreError> {
        self.conn.execute("UPDATE mesh_conversations SET unread = 0 WHERE id = ?1", params![conversation])?;
        Ok(())
    }

    pub fn mesh_save_draft(&mut self, conversation: &str, draft: Option<&str>) -> Result<(), StoreError> {
        let draft = draft.filter(|d| !d.trim().is_empty()).map(|d| d.chars().take(2000).collect::<String>());
        self.conn.execute("UPDATE mesh_conversations SET draft = ?2 WHERE id = ?1", params![conversation, draft])?;
        Ok(())
    }

    pub fn mesh_conversation_target(&self, conversation: &str) -> Result<Option<ConversationTarget>, StoreError> {
        Ok(self.conn.query_row("SELECT device_id, kind, peer_num, channel_index, channel_name FROM mesh_conversations WHERE id = ?1", params![conversation],
            |r| Ok(ConversationTarget { device: r.get(0)?, kind: r.get(1)?, peer: r.get(2)?, index: r.get(3)?, name: r.get(4)? })).optional()?)
    }

    /// Conversations for one node, newest first, with titles from aliases and the node database.
    pub fn mesh_conversations(&self, device: &str) -> Result<Vec<Conversation>, StoreError> {
        let mut st = self.conn.prepare(
            "SELECT c.id, c.device_id, c.kind, c.peer_num, c.channel_index, c.channel_name, c.last_at, c.unread, c.draft,
                    n.alias, n.long_name, n.short_name, n.last_heard, ch.privacy, ch.role, ch.name,
                    (SELECT text FROM mesh_messages m WHERE m.conversation_id = c.id ORDER BY created_at DESC, rowid DESC LIMIT 1),
                    (SELECT direction FROM mesh_messages m WHERE m.conversation_id = c.id ORDER BY created_at DESC, rowid DESC LIMIT 1)
             FROM mesh_conversations c
             LEFT JOIN mesh_nodes n ON n.device_id = c.device_id AND n.node_num = c.peer_num
             LEFT JOIN mesh_channels ch ON ch.device_id = c.device_id AND ch.idx = c.channel_index
             WHERE c.device_id = ?1
             ORDER BY COALESCE(c.last_at, '') DESC")?;
        let rows = st.query_map(params![device], |r| {
            let kind: String = r.get(2)?;
            let peer: Option<i64> = r.get(3)?;
            let index: Option<i64> = r.get(4)?;
            let cname: Option<String> = r.get(5)?;
            let (alias, long, short): (Option<String>, Option<String>, Option<String>) = (r.get(9)?, r.get(10)?, r.get(11)?);
            let (privacy, role, slot_name): (Option<String>, Option<String>, Option<String>) = (r.get(13)?, r.get(14)?, r.get(15)?);
            let same_group = role.as_deref().is_some_and(|r| r != "DISABLED") && slot_name.as_deref() == cname.as_deref();
            let (title, subtitle) = if kind == "direct" {
                let p = peer.unwrap_or(0);
                let id = format!("!{:08x}", p & 0xFFFF_FFFF);
                (alias.clone().or(long.clone()).or(short.clone()).unwrap_or_else(|| id.clone()), Some(if alias.is_some() { long.unwrap_or(id) } else { id }))
            } else {
                let name = cname.clone().filter(|n| !n.is_empty()).unwrap_or_else(|| if index == Some(0) { "Primary channel".into() } else { format!("Channel {}", index.unwrap_or(0)) });
                (name, None)
            };
            Ok(Conversation { id: r.get(0)?, device_id: r.get(1)?, kind, peer_num: peer, channel_index: index, channel_name: cname, title, subtitle,
                privacy: if same_group { privacy } else { None }, last_text: r.get(16)?, last_direction: r.get(17)?, last_at: r.get(6)?, unread: r.get(7)?, draft: r.get(8)?,
                last_heard: r.get(12)? })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn mesh_devices(&self) -> Result<Vec<(MeshIdentity, String, String)>, StoreError> {
        let mut st = self.conn.prepare("SELECT id, node_num, long_name, short_name, hw_model, firmware, transport, last_connected FROM mesh_devices ORDER BY last_connected DESC")?;
        let rows = st.query_map([], |r| Ok((MeshIdentity { id: r.get(0)?, num: r.get(1)?, long_name: r.get(2)?, short_name: r.get(3)?, hw_model: r.get(4)?, firmware: r.get(5)?,
            simulated: r.get::<_, String>(6)? == "simulator" }, r.get(6)?, r.get(7)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}

const MSG_SELECT: &str = "SELECT id, conversation_id, direction, packet_id, from_num, to_num, channel_index, text, created_at, rx_time, status, status_detail, proof, hops, snr, via_mqtt, attempts FROM mesh_messages";

fn message_row(r: &rusqlite::Row) -> rusqlite::Result<Message> {
    Ok(Message { id: r.get(0)?, conversation_id: r.get(1)?, direction: r.get(2)?, packet_id: r.get(3)?, from_num: r.get(4)?, to_num: r.get(5)?, channel_index: r.get(6)?,
        text: r.get(7)?, created_at: r.get(8)?, rx_time: r.get(9)?, status: r.get(10)?, status_detail: r.get(11)?, proof: r.get(12)?, hops: r.get(13)?, snr: r.get(14)?,
        via_mqtt: r.get::<_, i64>(15)? != 0, attempts: r.get(16)? })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn me() -> MeshIdentity { MeshIdentity { num: 0x5A0B0001, id: "!5a0b0001".into(), long_name: Some("Base".into()), short_name: Some("BS".into()), hw_model: None, firmware: Some("2.7.11".into()), simulated: false } }
    fn ack(from: i64, implicit: bool, error: &str, pki: bool) -> Report { Report::Ack { from, implicit, error: error.into(), pki } }

    #[test]
    fn delivery_states_only_move_forward_and_follow_the_protocol() {
        let ana = 0xA1;
        // Direct message: relay heard, then the recipient confirms (with its key).
        assert_eq!(advance("sending", ana, &ack(1, true, "NONE", false)).map(|x| x.0), Some("relayed"));
        assert_eq!(advance("relayed", ana, &ack(ana, false, "NONE", true)), Some(("delivered", None, Some("pki"))));
        // An ack from a node that is not the recipient is not a delivery.
        assert_eq!(advance("relayed", ana, &ack(0xB2, false, "NONE", false)), None);
        // Broadcast: a relay heard means delivered to the mesh.
        assert_eq!(advance("sending", BROADCAST, &ack(1, true, "NONE", false)).map(|x| x.0), Some("mesh"));
        // Errors fail it, unless it was already delivered.
        assert_eq!(advance("relayed", ana, &ack(1, true, "MAX_RETRANSMIT", false)).map(|x| x.0), Some("failed"));
        assert_eq!(advance("delivered", ana, &ack(1, true, "MAX_RETRANSMIT", false)), None);
        // A relay heard after delivery changes nothing; disconnects affect only "sending".
        assert_eq!(advance("delivered", ana, &ack(1, true, "NONE", false)), None);
        assert_eq!(advance("sending", ana, &Report::Disconnected).map(|x| x.0), Some("unconfirmed"));
        assert_eq!(advance("relayed", ana, &Report::Disconnected), None);
        assert!(failure_text("DUTY_CYCLE_LIMIT", false).contains("airtime"));
        assert!(failure_text("MAX_RETRANSMIT", false).contains("recipient"));
        assert!(failure_text("MAX_RETRANSMIT", true).contains("no other node"), "a group message has no single recipient");
    }

    #[test]
    fn messages_conversations_dedupe_and_drafts() {
        let mut st = Store::open_in_memory().unwrap();
        st.mesh_upsert_device(&me(), "serial").unwrap();
        st.mesh_upsert_nodes("!5a0b0001", &[MeshNode { num: 0xA1, id: "!000000a1".into(), long_name: Some("Ana".into()), short_name: Some("ANA".into()), hw_model: None,
            last_heard: Some(100), snr: None, hops_away: Some(0), has_public_key: true, alias: None }]).unwrap();
        st.mesh_replace_channels("!5a0b0001", &[MeshChannel { index: 0, role: "PRIMARY".into(), name: "".into(), privacy: Some("public".into()) },
            MeshChannel { index: 1, role: "SECONDARY".into(), name: "Hike".into(), privacy: Some("private".into()) }]).unwrap();
        // Our own node, if the radio reports it as a node, is not a contact.
        st.mesh_upsert_nodes("!5a0b0001", &[MeshNode { num: 0x5A0B0001, id: "!5a0b0001".into(), long_name: Some("Base".into()), short_name: None, hw_model: None,
            last_heard: Some(200), snr: None, hops_away: None, has_public_key: true, alias: None }]).unwrap();
        assert_eq!(st.mesh_nodes("!5a0b0001").unwrap().iter().map(|n| n.num).collect::<Vec<_>>(), [0xA1]);
        let dm = st.mesh_direct_conversation("!5a0b0001", 0xA1).unwrap();
        assert_eq!(st.mesh_direct_conversation("!5a0b0001", 0xA1).unwrap(), dm, "one conversation per person");
        let inc = Incoming { packet_id: Some(77), from: 0xA1, to: 0x5A0B0001, channel: 0, text: "hello", rx_time: Some(5), hops: Some(1), snr: None, via_mqtt: false };
        assert!(st.mesh_insert_incoming("!5a0b0001", &dm, &inc).unwrap().is_some());
        assert!(st.mesh_insert_incoming("!5a0b0001", &dm, &inc).unwrap().is_none(), "heard twice, stored once");
        let out = st.mesh_insert_outgoing("!5a0b0001", &dm, &Outgoing { from: 0x5A0B0001, to: 0xA1, channel: 0, text: "on my way", status: "sending" }).unwrap();
        st.mesh_set_sent(&out.id, 900).unwrap();
        assert_eq!(st.mesh_report("!5a0b0001", 900, &ack(0xA1, false, "NONE", true)).unwrap().unwrap().status, "delivered");
        let convs = st.mesh_conversations("!5a0b0001").unwrap();
        assert_eq!((convs[0].title.as_str(), convs[0].unread, convs[0].last_text.as_deref()), ("Ana", 1, Some("on my way")));
        st.mesh_set_alias("!5a0b0001", 0xA1, Some("Ana (camp)")).unwrap();
        st.mesh_mark_read(&dm).unwrap();
        st.mesh_save_draft(&dm, Some("see you")).unwrap();
        let c = &st.mesh_conversations("!5a0b0001").unwrap()[0];
        assert_eq!((c.title.as_str(), c.subtitle.as_deref(), c.unread, c.draft.as_deref()), ("Ana (camp)", Some("Ana"), 0, Some("see you")));
        // A group conversation shows the group's privacy only while the slot still holds that group.
        let g = st.mesh_group_conversation("!5a0b0001", 1, "Hike").unwrap();
        st.mesh_insert_outgoing("!5a0b0001", &g, &Outgoing { from: 0x5A0B0001, to: BROADCAST, channel: 1, text: "trail is muddy", status: "queued" }).unwrap();
        assert_eq!(st.mesh_queued("!5a0b0001").unwrap().len(), 1);
        let gc = st.mesh_conversations("!5a0b0001").unwrap().into_iter().find(|c| c.id == g).unwrap();
        assert_eq!((gc.title.as_str(), gc.privacy.as_deref()), ("Hike", Some("private")));
        st.mesh_replace_channels("!5a0b0001", &[MeshChannel { index: 1, role: "SECONDARY".into(), name: "Other".into(), privacy: Some("public".into()) }]).unwrap();
        let gc = st.mesh_conversations("!5a0b0001").unwrap().into_iter().find(|c| c.id == g).unwrap();
        assert_eq!(gc.privacy, None, "slot 1 is now another group");
    }

    #[test]
    fn disconnects_and_retries() {
        let mut st = Store::open_in_memory().unwrap();
        st.mesh_upsert_device(&me(), "simulator").unwrap();
        let c = st.mesh_direct_conversation("!5a0b0001", 0xB2).unwrap();
        let m = st.mesh_insert_outgoing("!5a0b0001", &c, &Outgoing { from: 1, to: 0xB2, channel: 0, text: "ping", status: "sending" }).unwrap();
        assert!(st.mesh_resend(&m.id).is_err(), "a message still sending cannot be re-sent");
        assert_eq!(st.mesh_disconnected("!5a0b0001").unwrap()[0].status, "unconfirmed");
        let again = st.mesh_resend(&m.id).unwrap();
        assert_eq!((again.status.as_str(), again.attempts, again.packet_id), ("sending", 2, None));
    }
}
