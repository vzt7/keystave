//! What external agents may change over MCP, and how Keystave asks the user first.
//!
//! `[mcp] permission` (primary root `config.toml`) is one of [`MCP_PERMISSION_LEVELS`]:
//! `read_only` refuses every write, `confirm_writes` (the default) asks the user before each write
//! through MCP elicitation, and `allow_writes` lets writes run (every write is still undoable from
//! `mutation_log`). Reads are never gated.
//!
//! - **MCP `2026-07-28` (stateless)**: the tool call answers with an `InputRequiredResult`
//!   holding an `elicitation/create` form and a blake3-MAC signed `requestState`; the client shows
//!   the form and retries with `inputResponses`. A `2026-07-28` client without `elicitation` gets
//!   `MissingRequiredClientCapability` (`-32021`).
//! - **Legacy handshake (`2024-11-05` ..= `2025-11-25`)**: on `stdio` when the client negotiated
//!   `elicitation` (`2025-06-18` / `2025-11-25`), the server sends a synchronous server-initiated
//!   `elicitation/create` request and awaits the user's decision; on stateless HTTP or clients
//!   without `elicitation`, writes return a clear `isError: true` refusal without executing.

use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

pub const MCP_PERMISSION_LEVELS: [&str; 3] = ["read_only", "confirm_writes", "allow_writes"];
pub const DEFAULT_MCP_PERMISSION: &str = McpPermission::DEFAULT.as_str();

/// The key of Keystave's confirmation inside `inputRequests` / `inputResponses`.
pub const CONFIRM_INPUT_KEY: &str = "keystave_confirm";
const STATE_TTL_SECS: u64 = 300;
const PREVIEW_NODES: usize = 3;
const PREVIEW_CHARS: usize = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpPermission {
    ReadOnly,
    ConfirmWrites,
    AllowWrites,
}

impl McpPermission {
    pub const DEFAULT: Self = Self::ConfirmWrites;

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim() {
            "read_only" => Some(Self::ReadOnly),
            "confirm_writes" => Some(Self::ConfirmWrites),
            "allow_writes" => Some(Self::AllowWrites),
            _ => None,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ReadOnly => "read_only",
            Self::ConfirmWrites => "confirm_writes",
            Self::AllowWrites => "allow_writes",
        }
    }
}

/// Whether a tool changes the vault. Unknown names count as writes.
pub fn is_write_tool(name: &str) -> bool {
    !matches!(
        name,
        "keystave_recall"
            | "keystave_overview"
            | "keystave_list_sources"
            | "keystave_read_document"
    )
}

/// Whether the client's declared capability object supports form-mode MCP elicitation.
pub fn client_supports_elicitation(capabilities: &Value) -> bool {
    capabilities
        .get("elicitation")
        .and_then(Value::as_object)
        .is_some_and(|e| e.is_empty() || e.contains_key("form"))
}

/// The elicitation form asking the user to allow one write (form mode, one boolean).
pub fn confirm_elicitation(tool: &str, args: &Value) -> Value {
    confirm_elicitation_for_version(tool, args, crate::MCP_PROTOCOL_VERSION)
}

/// Version-aware `elicitation/create` params (`2025-06-18` omits `"mode"`, while `2025-11-25` and
/// `2026-07-28` set `"mode": "form"`).
pub fn confirm_elicitation_for_version(tool: &str, args: &Value, protocol_version: &str) -> Value {
    let mut obj = serde_json::Map::new();
    if protocol_version != "2025-06-18" {
        obj.insert("mode".to_string(), json!("form"));
    }
    obj.insert(
        "message".to_string(),
        json!(format!(
            "Keystave: allow an external agent to {}?",
            describe_write(tool, args)
        )),
    );
    obj.insert(
        "requestedSchema".to_string(),
        json!({
            "type": "object",
            "properties": {
                "confirm": {
                    "type": "boolean",
                    "title": "Allow this change",
                    "description": "The change is recorded and can be undone from Keystave's mutation history.",
                    "default": false
                }
            },
            "required": ["confirm"]
        }),
    );
    Value::Object(obj)
}

/// Clear `isError: true` guidance returned when `confirm_writes` cannot interactively elicit the
/// user on a legacy handshake client or stateless HTTP transport.
pub fn legacy_confirm_refusal(tool: &str, args: &Value) -> String {
    format!(
        "Refused: Keystave's MCP permission is confirm_writes, and this MCP connection does not support interactive write confirmation (MCP elicitation). Proposed change: {}. Show the proposed change to the user, or ask them to switch Keystave › Settings › MCP permission to allow_writes (every write is recorded and undoable from mutation history).",
        describe_write(tool, args)
    )
}

/// `accept` with `confirm: true` approves; anything else (decline, cancel, false) does not.
pub fn elicitation_approved(result: &Value) -> bool {
    result.get("action").and_then(Value::as_str) == Some("accept")
        && result
            .get("content")
            .and_then(|c| c.get("confirm"))
            .and_then(Value::as_bool)
            == Some(true)
}

fn describe_write(tool: &str, args: &Value) -> String {
    let s = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string()
    };
    let clip = |text: &str| -> String {
        let flat: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if flat.chars().count() > PREVIEW_CHARS {
            format!("{}…", flat.chars().take(PREVIEW_CHARS).collect::<String>())
        } else {
            flat
        }
    };
    match tool {
        "keystave_upsert" => {
            let branch = s("branch_id");
            let case_id = s("case_id");
            let target = if !branch.is_empty() && branch != "main" {
                format!("the {branch} sandbox")
            } else if !case_id.is_empty() {
                format!("cases/{case_id}.md")
            } else {
                let pfile = s("principles_file");
                format!(
                    "principles/{}.md",
                    if pfile.is_empty() {
                        "core-principles"
                    } else {
                        &pfile
                    }
                )
            };
            let nodes = args
                .get("nodes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if nodes.is_empty() {
                let principles = args
                    .get("principles")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let preview: Vec<String> = principles
                    .iter()
                    .take(PREVIEW_NODES)
                    .map(|p| {
                        let field = |k: &str| p.get(k).and_then(Value::as_str).unwrap_or("");
                        format!(
                            "[{}] #{} {}",
                            {
                                let k = field("kind");
                                if k.is_empty() {
                                    "principle"
                                } else {
                                    k
                                }
                            },
                            field("id").trim_start_matches('#'),
                            clip(field("title"))
                        )
                    })
                    .collect();
                return format!(
                    "write {} principle(s) into {target}: {}",
                    principles.len(),
                    preview.join("; ")
                );
            }
            let preview: Vec<String> = nodes
                .iter()
                .take(PREVIEW_NODES)
                .map(|n| {
                    let field = |k: &str| n.get(k).and_then(Value::as_str).unwrap_or("");
                    let kind = {
                        let k = field("kind");
                        if k.is_empty() {
                            field("node_type")
                        } else {
                            k
                        }
                    };
                    format!(
                        "[{}] #{} {}",
                        kind,
                        field("id").trim_start_matches('#'),
                        clip(field("content"))
                    )
                })
                .collect();
            let more = nodes.len().saturating_sub(PREVIEW_NODES);
            format!(
                "write {} node(s) into {target}: {}{}",
                nodes.len(),
                preview.join("; "),
                if more > 0 {
                    format!(" (+{more} more)")
                } else {
                    String::new()
                }
            )
        }
        "keystave_invalidate" => format!(
            "falsify #{} in cases/{}.md (it is kept; downstream nodes become stale)",
            s("target_node_id").trim_start_matches('#'),
            s("case_id")
        ),
        "keystave_branch_what_if" => format!("create the what-if branch {}", s("branch_id")),
        "keystave_undo" => format!("undo mutation {}", s("mutation_id")),
        other => format!("run {other}"),
    }
}

// ── Signed requestState for the stateless (modern) round trip ──

fn state_key() -> &'static [u8; 32] {
    static KEY: OnceLock<[u8; 32]> = OnceLock::new();
    KEY.get_or_init(|| {
        let mut seed = Vec::with_capacity(32);
        seed.extend_from_slice(uuid::Uuid::new_v4().as_bytes());
        seed.extend_from_slice(uuid::Uuid::new_v4().as_bytes());
        *blake3::hash(&seed).as_bytes()
    })
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or_default()
}

fn call_digest(tool: &str, args: &Value) -> String {
    let canonical =
        serde_json::to_string(&json!({ "tool": tool, "arguments": args })).unwrap_or_default();
    blake3::hash(canonical.as_bytes()).to_hex().to_string()
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn from_hex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
        .collect()
}

/// An opaque state binding a confirmation to this exact call, valid for a few minutes. Keyed
/// with a per-process secret, so a client cannot forge or retarget it (replays of the same call
/// within the window are harmless: it is the same, approved write).
pub fn sign_request_state(tool: &str, args: &Value) -> String {
    let payload =
        json!({ "v": 1, "call": call_digest(tool, args), "exp": now_secs() + STATE_TTL_SECS })
            .to_string();
    let mac = blake3::keyed_hash(state_key(), payload.as_bytes());
    format!("{}.{}", to_hex(payload.as_bytes()), mac.to_hex())
}

/// True when `state` was signed by this process for this exact call and has not expired.
pub fn verify_request_state(state: &str, tool: &str, args: &Value) -> bool {
    let Some((payload_hex, mac_hex)) = state.split_once('.') else {
        return false;
    };
    let (Some(payload), Some(mac)) = (from_hex(payload_hex), from_hex(mac_hex)) else {
        return false;
    };
    let Ok(mac) = <[u8; 32]>::try_from(mac.as_slice()) else {
        return false;
    };
    // `blake3::Hash` compares in constant time.
    if blake3::keyed_hash(state_key(), &payload) != blake3::Hash::from(mac) {
        return false;
    }
    let Ok(claims) = serde_json::from_slice::<Value>(&payload) else {
        return false;
    };
    claims.get("call").and_then(Value::as_str) == Some(call_digest(tool, args).as_str())
        && claims
            .get("exp")
            .and_then(Value::as_u64)
            .is_some_and(|exp| exp >= now_secs())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_state_is_bound_to_the_call_and_tamper_proof() {
        let args = json!({ "case_id": "w", "nodes": [{ "id": "n-1" }] });
        let state = sign_request_state("keystave_upsert", &args);
        assert!(verify_request_state(&state, "keystave_upsert", &args));
        assert!(!verify_request_state(
            &state,
            "keystave_upsert",
            &json!({ "case_id": "x" })
        ));
        assert!(!verify_request_state(&state, "keystave_invalidate", &args));
        let (payload, mac) = state.split_once('.').unwrap();
        let forged_payload = to_hex(br#"{"v":1,"call":"x","exp":99999999999}"#);
        assert!(!verify_request_state(
            &format!("{forged_payload}.{mac}"),
            "keystave_upsert",
            &args
        ));
        assert!(!verify_request_state(
            &format!("{payload}.00"),
            "keystave_upsert",
            &args
        ));
        assert!(!verify_request_state("garbage", "keystave_upsert", &args));
    }

    #[test]
    fn only_an_explicit_yes_approves() {
        assert!(elicitation_approved(
            &json!({ "action": "accept", "content": { "confirm": true } })
        ));
        assert!(!elicitation_approved(
            &json!({ "action": "accept", "content": { "confirm": false } })
        ));
        assert!(!elicitation_approved(&json!({ "action": "decline" })));
        assert!(!elicitation_approved(&json!({ "action": "cancel" })));
    }

    #[test]
    fn the_form_says_what_would_change() {
        let form = confirm_elicitation(
            "keystave_upsert",
            &json!({ "case_id": "w", "branch_id": "what-if/a", "nodes": [{ "id": "#n-1", "kind": "note", "content": "补充" }] }),
        );
        let message = form["message"].as_str().unwrap();
        assert!(
            message.contains("what-if/a sandbox") && message.contains("#n-1 补充"),
            "{message}"
        );
        assert_eq!(
            form["requestedSchema"]["properties"]["confirm"]["type"],
            "boolean"
        );
        assert!(!is_write_tool("keystave_recall"));
        assert!(is_write_tool("keystave_upsert"));
        assert!(is_write_tool("keystave_undo"));
        assert!(is_write_tool("future_tool"));
        let undo_form = confirm_elicitation("keystave_undo", &json!({ "mutation_id": "mut-42" }));
        assert!(undo_form["message"].as_str().unwrap().contains("mut-42"));
    }
}
