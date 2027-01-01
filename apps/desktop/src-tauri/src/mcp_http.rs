//! Loopback MCP-over-HTTP endpoint for external agents (`POST /api/mcp`).
//!
//! The workbench UI and its IPC never travel over TCP (Tauri serves them on `tauri://localhost`),
//! so this listener exposes exactly one route and refuses anything a web page could forge:
//! * `Host` must be a loopback name on the bound port, which defeats DNS rebinding;
//! * any `Origin` header is rejected, because browsers attach one to every cross-site request
//!   while MCP clients do not;
//! * `Authorization: Bearer <token>` must match the MCP HTTP token stored in the host-local
//!   encrypted secret store (`~/.keystave/secrets.enc`, or `0600` `secrets.toml` fallback).

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use keystave_core::Vault;
use keystave_desktop_tauri::TauriHostBridge;
use serde_json::{json, Value};

pub const DEFAULT_MCP_HTTP_PORT: u16 = 4319;
pub const MCP_HTTP_PATH: &str = "/api/mcp";
const MAX_REQUEST_BYTES: usize = 8 * 1024 * 1024;

/// Reads the MCP HTTP bearer token from `<vault_root>/.keystave`'s dedicated secret store
/// (migrating legacy `config.toml` if present), creating it on first use.
#[cfg(test)]
pub fn load_or_create_access_token(vault_root: &Path) -> Result<String> {
    load_or_create_access_token_in_ks_dir(&vault_root.join(".keystave"))
}

/// Generates a fresh high-entropy `ks_<64hex>` bearer token without touching disk.
pub fn generate_ephemeral_access_token() -> String {
    format!(
        "ks_{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// Reads the MCP HTTP bearer token from `<ks_dir>`'s dedicated secret store
/// (`~/.keystave/secrets.enc`, or `0600` `secrets.toml` fallback), migrating any legacy plaintext
/// `[mcp] http_token` in `config.toml` or creating a fresh token on first use.
pub fn load_or_create_access_token_in_ks_dir(ks_dir: &Path) -> Result<String> {
    Vault::migrate_legacy_secrets_in_ks_dir(ks_dir).with_context(|| {
        format!(
            "migrating legacy secrets in {}",
            config_file_path_in_ks_dir(ks_dir).display()
        )
    })?;
    if let Some(token) = Vault::try_read_mcp_http_token_from_ks_dir(ks_dir).with_context(|| {
        format!(
            "reading MCP HTTP bearer token from {}",
            secret_store_path_in_ks_dir(ks_dir).display()
        )
    })? {
        return Ok(token);
    }
    let token = generate_ephemeral_access_token();
    Vault::write_mcp_http_token_to_ks_dir(ks_dir, &token).with_context(|| {
        format!(
            "storing MCP HTTP bearer token in {}",
            secret_store_path_in_ks_dir(ks_dir).display()
        )
    })?;
    Ok(token)
}

#[cfg(test)]
pub fn config_file_path(vault_root: &Path) -> PathBuf {
    config_file_path_in_ks_dir(&vault_root.join(".keystave"))
}

pub fn config_file_path_in_ks_dir(ks_dir: &Path) -> PathBuf {
    ks_dir.join("config.toml")
}

pub fn secret_store_path_in_ks_dir(ks_dir: &Path) -> PathBuf {
    Vault::secret_store_path_in_ks_dir(ks_dir)
}

pub fn bind_loopback_listener(preferred_port: u16) -> Result<(TcpListener, u16)> {
    for candidate in preferred_port..=preferred_port.saturating_add(50) {
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", candidate)) {
            let actual_port = listener.local_addr()?.port();
            return Ok((listener, actual_port));
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let actual_port = listener.local_addr()?.port();
    Ok((listener, actual_port))
}

#[derive(Clone)]
pub struct McpHttpServer {
    bridge: Arc<TauriHostBridge>,
    token: Arc<str>,
    port: u16,
    on_rpc: Arc<dyn Fn() + Send + Sync>,
}

impl McpHttpServer {
    pub fn new(bridge: Arc<TauriHostBridge>, token: String, port: u16) -> Self {
        Self {
            bridge,
            token: token.into(),
            port,
            on_rpc: Arc::new(|| {}),
        }
    }

    /// Runs `hook` after every served RPC (the desktop shell refreshes its tray badge).
    pub fn with_rpc_hook(self, hook: Arc<dyn Fn() + Send + Sync>) -> Self {
        Self {
            on_rpc: hook,
            ..self
        }
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn endpoint(&self) -> String {
        format!("http://127.0.0.1:{}{MCP_HTTP_PATH}", self.port)
    }

    /// Blocks the calling thread, serving each connection on its own thread.
    pub fn serve(self, listener: TcpListener) {
        for stream in listener.incoming().flatten() {
            let server = self.clone();
            std::thread::spawn(move || {
                if let Err(err) = server.handle_connection(stream) {
                    eprintln!("[keystave] mcp http connection error: {err:#}");
                }
            });
        }
    }

    fn handle_connection(&self, mut stream: TcpStream) -> Result<()> {
        let Some(request) = read_http_request(&mut stream)? else {
            return Ok(());
        };
        let response = self.respond(&request);
        write_http_response(&mut stream, &response)
    }

    pub fn respond(&self, request: &HttpRequest) -> HttpResponse {
        if let Err(rejection) = self.authorize(request) {
            return rejection;
        }
        if request.path != MCP_HTTP_PATH {
            return HttpResponse::error(404, "Not Found", "unknown route");
        }
        if !request.method.eq_ignore_ascii_case("POST") {
            let mut resp = HttpResponse::error(405, "Method Not Allowed", "use POST");
            resp.extra_headers.push(("Allow".into(), "POST".into()));
            return resp;
        }
        if let Some(proto_ver) = request
            .header("mcp-protocol-version")
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !keystave_core::is_supported_protocol_version(proto_ver) {
                let err = keystave_core::JsonRpcError::unsupported_version(proto_ver);
                return HttpResponse::json(
                    400,
                    "Bad Request",
                    &json!({
                        "jsonrpc": "2.0",
                        "id": null,
                        "error": err,
                    }),
                );
            }
        }

        let rpc: Value = match serde_json::from_slice(&request.body) {
            Ok(value) => value,
            Err(err) => {
                return HttpResponse::json(
                    400,
                    "Bad Request",
                    &json!({
                        "jsonrpc": "2.0",
                        "id": null,
                        "error": { "code": -32700, "message": format!("Parse error: {err}") }
                    }),
                )
            }
        };

        if let Value::Array(items) = rpc {
            if items.is_empty() {
                return HttpResponse::json(
                    400,
                    "Bad Request",
                    &json!({
                        "jsonrpc": "2.0",
                        "id": null,
                        "error": { "code": -32600, "message": "Invalid Request: empty JSON-RPC batch" }
                    }),
                );
            }
            let mut replies = Vec::new();
            for item in items {
                if let Some(reply) = self.dispatch_single_rpc(item) {
                    replies.push(reply);
                }
            }
            if replies.is_empty() {
                return HttpResponse::accepted_empty();
            }
            return HttpResponse::json(200, "OK", &Value::Array(replies));
        }

        match self.dispatch_single_rpc(rpc) {
            Some(rpc_response) => HttpResponse::json(200, "OK", &rpc_response),
            None => HttpResponse::accepted_empty(),
        }
    }

    fn dispatch_single_rpc(&self, rpc: Value) -> Option<Value> {
        if keystave_core::is_jsonrpc_notification_or_response(&rpc) {
            return None;
        }
        let result = self
            .bridge
            .dispatch_http_mcp_rpc(rpc)
            .unwrap_or_else(|e| json!({ "error": e.to_string() }));
        (self.on_rpc)();
        let rpc_response = result.get("rpc_response").cloned().unwrap_or(result);
        if rpc_response.is_null() {
            None
        } else {
            Some(rpc_response)
        }
    }

    fn authorize(&self, request: &HttpRequest) -> Result<(), HttpResponse> {
        let host_ok = request.header("host").is_some_and(|host| {
            let allowed = [
                format!("127.0.0.1:{}", self.port),
                format!("localhost:{}", self.port),
                format!("[::1]:{}", self.port),
            ];
            allowed.iter().any(|a| a.eq_ignore_ascii_case(host))
        });
        if !host_ok {
            return Err(HttpResponse::error(403, "Forbidden", "invalid Host header"));
        }
        if request.header("origin").is_some() {
            return Err(HttpResponse::error(
                403,
                "Forbidden",
                "browser-originated requests are not accepted",
            ));
        }
        let presented = request
            .header("authorization")
            .and_then(|v| {
                v.strip_prefix("Bearer ")
                    .or_else(|| v.strip_prefix("bearer "))
            })
            .map(str::trim)
            .unwrap_or("");
        if !constant_time_eq(presented.as_bytes(), self.token.as_bytes()) {
            let mut resp =
                HttpResponse::error(401, "Unauthorized", "missing or invalid bearer token");
            resp.extra_headers.push((
                "WWW-Authenticate".into(),
                "Bearer realm=\"keystave-mcp\"".into(),
            ));
            return Err(resp);
        }
        Ok(())
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[derive(Debug, Default)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

impl HttpRequest {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .get(&name.to_ascii_lowercase())
            .map(String::as_str)
    }
}

#[derive(Debug)]
pub struct HttpResponse {
    pub status: u16,
    pub reason: &'static str,
    pub body: Vec<u8>,
    pub extra_headers: Vec<(String, String)>,
}

impl HttpResponse {
    fn json(status: u16, reason: &'static str, value: &Value) -> Self {
        Self {
            status,
            reason,
            body: serde_json::to_vec(value).unwrap_or_default(),
            extra_headers: Vec::new(),
        }
    }

    fn error(status: u16, reason: &'static str, message: &str) -> Self {
        Self::json(status, reason, &json!({ "error": message }))
    }

    fn accepted_empty() -> Self {
        Self {
            status: 202,
            reason: "Accepted",
            body: Vec::new(),
            extra_headers: Vec::new(),
        }
    }
}

fn read_http_request(stream: &mut TcpStream) -> Result<Option<HttpRequest>> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut buf = Vec::with_capacity(8192);
    let mut chunk = [0u8; 8192];
    let mut header_end: Option<usize> = None;
    let mut headers: HashMap<String, String> = HashMap::new();
    let mut content_length: usize = 0;
    let mut is_chunked = false;

    loop {
        let n = match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(err)
                if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut =>
            {
                break;
            }
            Err(err) => return Err(err.into()),
        };
        buf.extend_from_slice(&chunk[..n]);
        if buf.len() > MAX_REQUEST_BYTES {
            anyhow::bail!("request exceeds {MAX_REQUEST_BYTES} bytes");
        }

        if header_end.is_none() {
            if let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4) {
                header_end = Some(end);
                headers = parse_headers(&buf[..end]);
                if headers
                    .get("expect")
                    .is_some_and(|v| v.to_ascii_lowercase().contains("100-continue"))
                {
                    let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
                    let _ = stream.flush();
                }
                is_chunked = headers
                    .get("transfer-encoding")
                    .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));
                if !is_chunked {
                    content_length = headers
                        .get("content-length")
                        .and_then(|v| v.parse().ok())
                        .unwrap_or(0);
                    if content_length > MAX_REQUEST_BYTES {
                        anyhow::bail!("request exceeds {MAX_REQUEST_BYTES} bytes");
                    }
                }
            }
        }
        if let Some(end) = header_end {
            if is_chunked {
                if decode_chunked_body(&buf[end..])?.is_some() {
                    break;
                }
            } else if buf.len() >= end + content_length {
                break;
            }
        }
    }

    let Some(end) = header_end else {
        return Ok(None);
    };
    let head = String::from_utf8_lossy(&buf[..end]);
    let mut request_line = head.lines().next().unwrap_or("").split_whitespace();
    let method = request_line.next().unwrap_or("").to_string();
    let path = request_line
        .next()
        .unwrap_or("/")
        .split('?')
        .next()
        .unwrap_or("/")
        .to_string();
    let body = if is_chunked {
        decode_chunked_body(&buf[end..])?
            .ok_or_else(|| anyhow::anyhow!("incomplete chunked HTTP request body"))?
    } else {
        let body_end = (end + content_length).min(buf.len());
        buf[end..body_end].to_vec()
    };
    Ok(Some(HttpRequest {
        method,
        path,
        headers,
        body,
    }))
}

fn decode_chunked_body(raw: &[u8]) -> Result<Option<Vec<u8>>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    loop {
        let Some(rel_crlf) = raw[pos..].windows(2).position(|w| w == b"\r\n") else {
            return Ok(None);
        };
        let line_end = pos + rel_crlf;
        let size_line =
            std::str::from_utf8(&raw[pos..line_end]).context("invalid UTF-8 in HTTP chunk size")?;
        let hex = size_line.split(';').next().unwrap_or("").trim();
        if hex.is_empty() {
            anyhow::bail!("empty HTTP chunk size");
        }
        let chunk_size = usize::from_str_radix(hex, 16).context("invalid hex HTTP chunk size")?;
        pos = line_end + 2;
        if chunk_size == 0 {
            let tail = &raw[pos..];
            if tail.starts_with(b"\r\n") || tail.windows(4).any(|w| w == b"\r\n\r\n") {
                return Ok(Some(out));
            }
            return Ok(None);
        }
        if out.len().saturating_add(chunk_size) > MAX_REQUEST_BYTES {
            anyhow::bail!("chunked request exceeds {MAX_REQUEST_BYTES} bytes");
        }
        if raw.len() < pos + chunk_size + 2 {
            return Ok(None);
        }
        if &raw[pos + chunk_size..pos + chunk_size + 2] != b"\r\n" {
            anyhow::bail!("missing CRLF terminator after HTTP chunk");
        }
        out.extend_from_slice(&raw[pos..pos + chunk_size]);
        pos += chunk_size + 2;
    }
}

fn parse_headers(head: &[u8]) -> HashMap<String, String> {
    String::from_utf8_lossy(head)
        .lines()
        .skip(1)
        .filter_map(|line| line.split_once(':'))
        .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string()))
        .collect()
}

fn write_http_response(stream: &mut TcpStream, response: &HttpResponse) -> Result<()> {
    let mut head = if response.body.is_empty() && matches!(response.status, 202 | 204) {
        format!(
            "HTTP/1.1 {} {}\r\nContent-Length: 0\r\nCache-Control: no-store\r\nConnection: close\r\n",
            response.status, response.reason,
        )
    } else {
        format!(
            "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
            response.status,
            response.reason,
            response.body.len()
        )
    };
    for (name, value) in &response.extra_headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    if !response.body.is_empty() {
        stream.write_all(&response.body)?;
    }
    Ok(())
}

/// Client configuration snippet for MCP hosts that speak Streamable HTTP.
pub fn http_client_config_json(endpoint: &str, token: &str) -> String {
    serde_json::to_string_pretty(&json!({
        "mcpServers": {
            "keystave": {
                "type": "http",
                "url": endpoint,
                "headers": { "Authorization": format!("Bearer {token}") }
            }
        }
    }))
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use keystave_core::{RouterSection, VaultSection};

    fn server(tmp: &Path) -> McpHttpServer {
        let bridge = Arc::new(TauriHostBridge::open_or_init(tmp, 640, 480).expect("bridge"));
        McpHttpServer::new(bridge, "ks_test_token_0123456789abcdef0123".into(), 4319)
    }

    fn request(headers: &[(&str, &str)], body: &str) -> HttpRequest {
        HttpRequest {
            method: "POST".into(),
            path: MCP_HTTP_PATH.into(),
            headers: headers
                .iter()
                .map(|(k, v)| (k.to_ascii_lowercase(), v.to_string()))
                .collect(),
            body: body.as_bytes().to_vec(),
        }
    }

    const LIST_TOOLS: &str = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}"#;

    #[test]
    fn accepts_authorized_loopback_client() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let resp = server(tmp.path()).respond(&request(
            &[
                ("Host", "127.0.0.1:4319"),
                ("Authorization", "Bearer ks_test_token_0123456789abcdef0123"),
            ],
            LIST_TOOLS,
        ));
        assert_eq!(resp.status, 200);
        let body: Value = serde_json::from_slice(&resp.body).expect("json");
        assert!(
            body["result"]["tools"].is_array(),
            "unexpected body: {body}"
        );
    }

    #[test]
    fn rejects_browser_origin_rebinding_and_missing_token() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let srv = server(tmp.path());
        let auth = ("Authorization", "Bearer ks_test_token_0123456789abcdef0123");

        let cross_site = srv.respond(&request(
            &[
                ("Host", "127.0.0.1:4319"),
                ("Origin", "https://evil.example"),
                auth,
            ],
            LIST_TOOLS,
        ));
        assert_eq!(cross_site.status, 403);

        let rebinding = srv.respond(&request(&[("Host", "evil.example:4319"), auth], LIST_TOOLS));
        assert_eq!(rebinding.status, 403);

        let no_token = srv.respond(&request(&[("Host", "localhost:4319")], LIST_TOOLS));
        assert_eq!(no_token.status, 401);

        let wrong_token = srv.respond(&request(
            &[("Host", "localhost:4319"), ("Authorization", "Bearer nope")],
            LIST_TOOLS,
        ));
        assert_eq!(wrong_token.status, 401);
    }

    #[test]
    fn serves_only_the_mcp_route() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let srv = server(tmp.path());
        let mut req = request(
            &[
                ("Host", "127.0.0.1:4319"),
                ("Authorization", "Bearer ks_test_token_0123456789abcdef0123"),
            ],
            r#"{"command":"snapshot_state"}"#,
        );
        req.path = "/api/ipc".into();
        assert_eq!(srv.respond(&req).status, 404);
        req.path = MCP_HTTP_PATH.into();
        req.method = "GET".into();
        let method_not_allowed = srv.respond(&req);
        assert_eq!(method_not_allowed.status, 405);
        assert!(method_not_allowed
            .extra_headers
            .iter()
            .any(|(k, v)| k == "Allow" && v == "POST"));
    }

    #[test]
    fn access_token_lives_in_secret_store_and_survives_router_writes() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let first = load_or_create_access_token(tmp.path()).expect("token");
        let second = load_or_create_access_token(tmp.path()).expect("token again");
        assert_eq!(first, second);
        assert!(first.starts_with("ks_") && first.len() == 67);
        let store_path = secret_store_path_in_ks_dir(&tmp.path().join(".keystave"));
        assert!(store_path.is_file(), "secret store file must exist");

        // Saving BYOK settings rewrites config.toml; neither the token nor the BYOK key may
        // appear in config.toml, and both must survive in the dedicated secret store.
        Vault::write_router_config_to_root(
            tmp.path(),
            &VaultSection::default(),
            &RouterSection {
                api_key: "sk-test".into(),
                ..RouterSection::default()
            },
        )
        .expect("router write");
        let raw_cfg = std::fs::read_to_string(config_file_path(tmp.path())).expect("config");
        assert!(
            !raw_cfg.contains(&first),
            "token leaked into config.toml:\n{raw_cfg}"
        );
        assert!(
            !raw_cfg.contains("sk-test"),
            "api_key leaked into config.toml:\n{raw_cfg}"
        );
        assert_eq!(
            Vault::read_mcp_http_token_from_root(tmp.path()).as_deref(),
            Some(first.as_str())
        );
        assert_eq!(
            Vault::read_router_config_from_root(tmp.path()).api_key,
            "sk-test"
        );
    }

    #[test]
    fn unparsable_config_is_never_overwritten() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let path = config_file_path(tmp.path());
        std::fs::create_dir_all(path.parent().expect("parent")).expect("mkdir");
        std::fs::write(&path, "[router\nbroken").expect("write");
        assert!(load_or_create_access_token(tmp.path()).is_err());
        assert_eq!(
            std::fs::read_to_string(&path).expect("read"),
            "[router\nbroken"
        );
    }

    #[test]
    fn unreadable_secret_store_is_never_overwritten_with_new_token() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let ks_dir = tmp.path().join(".keystave");
        std::fs::create_dir_all(&ks_dir).expect("mkdir");
        let enc_path = ks_dir.join(keystave_core::ENCRYPTED_SECRETS_FILE);
        std::fs::write(&enc_path, "{corrupt envelope").expect("write");
        assert!(load_or_create_access_token(tmp.path()).is_err());
        assert_eq!(
            std::fs::read_to_string(&enc_path).expect("read"),
            "{corrupt envelope"
        );
    }

    fn copy_dir_recursive(src: &Path, dst: &Path) {
        std::fs::create_dir_all(dst).expect("mkdir");
        for entry in std::fs::read_dir(src).expect("read_dir") {
            let entry = entry.expect("entry");
            let ty = entry.file_type().expect("file_type");
            let to = dst.join(entry.file_name());
            if ty.is_dir() {
                copy_dir_recursive(&entry.path(), &to);
            } else if ty.is_file() {
                std::fs::copy(entry.path(), &to).expect("copy");
            }
        }
    }

    fn post_mcp_http(port: u16, token: &str, rpc: &Value) -> (u16, Value) {
        let body = serde_json::to_vec(rpc).expect("serialize rpc");
        let req = format!(
            "POST {MCP_HTTP_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        );
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect loopback");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("timeout");
        stream.write_all(req.as_bytes()).expect("write head");
        stream.write_all(&body).expect("write body");
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).expect("read response");
        let sep = raw
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("http header separator");
        let head = String::from_utf8_lossy(&raw[..sep]);
        let status: u16 = head
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse().ok())
            .expect("http status");
        let json_body: Value = serde_json::from_slice(&raw[sep + 4..]).expect("json response");
        (status, json_body)
    }

    #[test]
    #[cfg(unix)] // The desktop still holds an open connection to the moved directory.
    fn http_keeps_a_pinned_write_receipt_when_the_open_project_goes_offline() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("profile");
        let a = tmp.path().join("A");
        let b = tmp.path().join("B");
        let bridge =
            Arc::new(TauriHostBridge::open_workspace(home.clone(), Some(&a), 640, 360).unwrap());
        let server = McpHttpServer::new(bridge.clone(), "test-token".into(), 4319);
        let state = bridge
            .dispatch_ipc_command("set_mcp_permission", json!({"level":"allow_writes"}))
            .unwrap();
        let aid = state["active_project_id"].as_str().unwrap();
        Vault::init(&b).unwrap();
        let bid = keystave_core::register_project_in_home(&home, &b)
            .unwrap()
            .project_id;
        keystave_core::write_mcp_tray_config_in_home(&home, &bid, Some(aid), "none", false)
            .unwrap();

        // Leave an unseen revision. Refreshing A before dispatch would now require
        // its missing writer lock, even before the next periodic safety scan.
        Vault::open(&a)
            .unwrap()
            .create_source_document("sources/new.md", "A")
            .unwrap();
        std::fs::rename(&a, tmp.path().join("offline")).unwrap();
        let rpc = json!({"jsonrpc":"2.0","id":9,"method":"tools/call","params":{
            "name":"keystave_upsert","arguments":{"case_id":"getting-started",
                "nodes":[{"id":"only-in-b","kind":"note","content":"B"}]}}});
        let response = server.respond(&request(
            &[
                ("Host", "127.0.0.1:4319"),
                ("Authorization", "Bearer test-token"),
            ],
            &rpc.to_string(),
        ));
        let reply: Value = serde_json::from_slice(&response.body).unwrap();
        assert_eq!(reply["id"], 9, "{reply}");
        assert_eq!(reply["result"]["isError"], false, "{reply}");
        let history = Vault::open(&b)
            .unwrap()
            .overview()
            .unwrap()
            .recent_mutations;
        assert_eq!(history.len(), 1);
        assert_eq!(
            reply["result"]["structuredContent"]["mutation_id"],
            history[0].mutation_id
        );
        assert!(!a.exists());
        bridge
            .with_controller(|wb| {
                assert_eq!(wb.active_project_id, aid);
                assert_eq!(wb.active_file_path, state["active_file_path"]);
                assert_eq!(wb.revisions().files, state["revisions"]["files"]);
                assert!(!wb
                    .current_scene
                    .nodes
                    .iter()
                    .any(|n| n.node_id.ends_with("only-in-b")));
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn http_confirmation_cannot_follow_a_desktop_project_switch() {
        let tmp = tempfile::tempdir().unwrap();
        let a = tmp.path().join("a");
        let b = tmp.path().join("b");
        let server = server(&a);
        let call = |params: &Value| {
            let rpc = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":params});
            let reply = server.respond(&request(
                &[
                    ("Host", "127.0.0.1:4319"),
                    ("Authorization", "Bearer ks_test_token_0123456789abcdef0123"),
                ],
                &rpc.to_string(),
            ));
            assert_eq!(reply.status, 200);
            serde_json::from_slice::<Value>(&reply.body).unwrap()
        };
        let mut params = json!({
            "_meta": {
                "io.modelcontextprotocol/protocolVersion":"2026-07-28",
                "io.modelcontextprotocol/clientCapabilities":{"elicitation":{"form":{}}}
            },
            "name":"keystave_upsert",
            "arguments":{"case_id":"scope-test","nodes":[{"id":"probe","kind":"fact","content":"test"}]}
        });
        let asked = call(&params);
        assert_eq!(asked["result"]["resultType"], "input_required", "{asked}");
        server
            .bridge
            .dispatch_ipc_command("open_or_init_project_directory", json!({"path":b}))
            .unwrap();
        params["requestState"] = asked["result"]["requestState"].clone();
        params["inputResponses"] =
            json!({"keystave_confirm":{"action":"accept","content":{"confirm":true}}});
        let refused = call(&params);
        assert_eq!(refused["error"]["code"], -32602, "{refused}");
        for root in [&a, &b] {
            assert!(!root.join(".keystave/cases/scope-test.md").exists());
        }
    }

    #[test]
    fn live_loopback_http_multi_turn_agentic_session_with_confirm_writes() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let tmp = tempfile::tempdir().expect("tempdir");
        let ds = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../tests/datasets/ds-adr-incident");
        for sub in ["cases", "principles"] {
            copy_dir_recursive(&ds.join(sub), &tmp.path().join(".keystave").join(sub));
        }
        copy_dir_recursive(&ds.join("sources"), tmp.path());

        let bridge = Arc::new(TauriHostBridge::open_or_init(tmp.path(), 800, 600).expect("bridge"));
        let snapshot = bridge
            .dispatch_ipc_command("snapshot_state", json!({}))
            .unwrap();
        bridge
            .dispatch_ipc_command(
                "set_active_project_mode",
                json!({ "mode": "adr_architect", "_origin": {
                    "project_id": snapshot["active_project_id"],
                    "project_root": snapshot["active_project_root"],
                    "branch_id": snapshot["active_branch_id"]
                }}),
            )
            .expect("set_active_project_mode");
        let token = load_or_create_access_token(tmp.path()).expect("token");
        bridge
            .dispatch_ipc_command("set_mcp_permission", json!({ "level": "confirm_writes" }))
            .expect("set_mcp_permission");

        let (listener, port) = bind_loopback_listener(0).expect("bind ephemeral port");
        let rpc_calls = Arc::new(AtomicUsize::new(0));
        let rpc_calls_hook = Arc::clone(&rpc_calls);
        let srv = McpHttpServer::new(Arc::clone(&bridge), token.clone(), port).with_rpc_hook(
            Arc::new(move || {
                rpc_calls_hook.fetch_add(1, Ordering::SeqCst);
            }),
        );
        std::thread::spawn(move || srv.serve(listener));

        let no_elicit_meta = json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {}
        });
        let base_meta = json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {
                "elicitation": { "form": {} }
            }
        });

        // Turn 1: `server/discover` over TCP loopback
        let (s1, r1) = post_mcp_http(
            port,
            &token,
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "server/discover", "params": { "_meta": base_meta } }),
        );
        assert_eq!(s1, 200);
        assert_eq!(r1["result"]["ttlMs"], 0);
        assert_eq!(r1["result"]["cacheScope"], "private");
        assert!(r1["result"]["instructions"]
            .as_str()
            .unwrap_or("")
            .contains("keystave_recall"));

        // Turn 2: `keystave_recall` inspects the seeded ADR case
        let (s2, r2) = post_mcp_http(
            port,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "_meta": base_meta,
                    "name": "keystave_recall",
                    "arguments": { "case_ids": ["adr-201-wal-checkpoint-storm"] }
                }
            }),
        );
        assert_eq!(s2, 200);
        assert!(r2["result"]["structuredContent"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["id"] == "h-201" && n["status"] == "falsified"));

        // Turn 2.5: Client without `elicitation.form` capability gets `-32021` under `confirm_writes`
        let (s_cap, r_cap) = post_mcp_http(
            port,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 25,
                "method": "tools/call",
                "params": {
                    "_meta": no_elicit_meta,
                    "name": "keystave_upsert",
                    "arguments": {
                        "case_id": "adr-201-wal-checkpoint-storm",
                        "nodes": [{ "id": "f-109", "kind": "fact", "content": "probe" }]
                    }
                }
            }),
        );
        assert_eq!(s_cap, 200);
        assert_eq!(r_cap["error"]["code"], -32021, "{r_cap}");

        // Turn 3: `keystave_upsert` with `elicitation.form` triggers `input_required` elicitation
        let upsert_args = json!({
            "case_id": "adr-201-wal-checkpoint-storm",
            "nodes": [{
                "id": "f-109",
                "kind": "fact",
                "content": "Canary shard p99 stabilized at 2.9ms after sqlite3_reset pool fix",
                "event_time": "2026-09-12",
                "entities": ["SqliteStore"],
                "sources": ["sources/2026-09-11-oncall-transcript.md#L4-L6 \"Oncall Transcript\""],
                "supports": ["#d-402"]
            }]
        });
        let (s3, r3) = post_mcp_http(
            port,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "_meta": base_meta,
                    "name": "keystave_upsert",
                    "arguments": upsert_args
                }
            }),
        );
        assert_eq!(s3, 200);
        assert_eq!(
            r3["result"]["resultType"], "input_required",
            "expected elicitation: {r3}"
        );
        let req_state = r3["result"]["requestState"]
            .as_str()
            .expect("missing requestState")
            .to_string();

        // Turn 4: Resume with `action: "accept"` and exact `requestState`
        let before = bridge.with_controller(|wb| Ok(wb.revisions())).unwrap();
        let (s4, r4) = post_mcp_http(
            port,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "_meta": base_meta,
                    "name": "keystave_upsert",
                    "arguments": upsert_args,
                    "requestState": req_state,
                    "inputResponses": {
                        "keystave_confirm": {
                            "action": "accept",
                            "content": { "confirm": true }
                        }
                    }
                }
            }),
        );
        assert_eq!(s4, 200);
        assert_eq!(r4["result"]["resultType"], "complete", "{r4}");
        assert_eq!(r4["result"]["isError"], false, "{r4}");
        assert_eq!(rpc_calls.load(Ordering::SeqCst), 5);
        bridge
            .with_controller(|wb| {
                assert!(wb.revisions().scene > before.scene);
                assert!(wb.revisions().files > before.files);
                assert!(wb.revisions().mutations > before.mutations);
                assert!(wb
                    .current_scene
                    .nodes
                    .iter()
                    .any(|n| n.node_id.trim_start_matches('#') == "f-109"));
                Ok(())
            })
            .unwrap();
        let disk = std::fs::read_to_string(
            tmp.path()
                .join(".keystave/cases/adr-201-wal-checkpoint-storm.md"),
        )
        .expect("read case");
        assert!(disk.contains("#f-109"), "expected #f-109 on disk:\n{disk}");
    }

    fn post_raw_http(port: u16, raw_request: &str) -> (u16, String, Vec<u8>) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("connect loopback");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("timeout");
        stream
            .write_all(raw_request.as_bytes())
            .expect("write raw http");
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).expect("read response");
        let sep = raw
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("http header separator");
        let head = String::from_utf8_lossy(&raw[..sep]).into_owned();
        let status: u16 = head
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse().ok())
            .expect("http status");
        (status, head, raw[sep + 4..].to_vec())
    }

    #[test]
    fn legacy_streamable_http_handshake_202_notifications_chunked_prompts_and_confirm_fallback() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let tmp = tempfile::tempdir().expect("tempdir");
        let bridge = Arc::new(TauriHostBridge::open_or_init(tmp.path(), 800, 600).expect("bridge"));
        let token = load_or_create_access_token(tmp.path()).expect("token");
        bridge
            .dispatch_ipc_command("set_mcp_permission", json!({ "level": "confirm_writes" }))
            .expect("set_mcp_permission");

        let (listener, port) = bind_loopback_listener(0).expect("bind ephemeral port");
        let rpc_calls = Arc::new(AtomicUsize::new(0));
        let rpc_calls_hook = Arc::clone(&rpc_calls);
        let srv = McpHttpServer::new(Arc::clone(&bridge), token.clone(), port).with_rpc_hook(
            Arc::new(move || {
                rpc_calls_hook.fetch_add(1, Ordering::SeqCst);
            }),
        );
        std::thread::spawn(move || srv.serve(listener));

        // 1. Legacy `initialize` handshake over POST /api/mcp
        let (s1, r1) = post_mcp_http(
            port,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": { "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": { "name": "cursor", "version": "1.0" } }
            }),
        );
        assert_eq!(s1, 200);
        assert_eq!(r1["result"]["protocolVersion"], "2025-11-25");
        assert!(r1["result"]["capabilities"]["prompts"].is_object());
        assert!(r1["result"]["instructions"]
            .as_str()
            .unwrap()
            .contains("keystave_recall"));
        assert!(r1["result"].get("resultType").is_none());

        // 2. `notifications/initialized` returns `202 Accepted` with empty body (never forges id: 1)
        let notif_body = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
        let notif_req = format!(
            "POST {MCP_HTTP_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nMCP-Protocol-Version: 2025-11-25\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{notif_body}",
            notif_body.len()
        );
        let (s2, _h2, b2) = post_raw_http(port, &notif_req);
        assert_eq!(s2, 202);
        assert!(b2.is_empty(), "202 Accepted must have empty body");
        assert_eq!(
            rpc_calls.load(Ordering::SeqCst),
            1,
            "notification must not increment rpc call counter"
        );

        // 3. `Transfer-Encoding: chunked` POST for `prompts/list` with `MCP-Protocol-Version`
        let p_list = r#"{"jsonrpc":"2.0","id":2,"method":"prompts/list","params":{}}"#;
        let split = 20;
        let chunked = format!(
            "{:x}\r\n{}\r\n{:x}\r\n{}\r\n0\r\n\r\n",
            split,
            &p_list[..split],
            p_list.len() - split,
            &p_list[split..]
        );
        let chunked_req = format!(
            "POST {MCP_HTTP_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nMCP-Protocol-Version: 2025-11-25\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{chunked}"
        );
        let (s3, _h3, b3) = post_raw_http(port, &chunked_req);
        assert_eq!(s3, 200);
        let r3: Value = serde_json::from_slice(&b3).expect("chunked json");
        assert_eq!(r3["result"]["prompts"].as_array().unwrap().len(), 6);

        // 4. Unsupported `MCP-Protocol-Version` header returns 400 with -32022
        let bad_ver_body = r#"{"jsonrpc":"2.0","id":3,"method":"ping","params":{}}"#;
        let bad_ver_req = format!(
            "POST {MCP_HTTP_PATH} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nMCP-Protocol-Version: 2099-01-01\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{bad_ver_body}",
            bad_ver_body.len()
        );
        let (s4, _h4, b4) = post_raw_http(port, &bad_ver_req);
        assert_eq!(s4, 400);
        let r4: Value = serde_json::from_slice(&b4).expect("bad ver json");
        assert_eq!(r4["error"]["code"], -32022);

        // 5. JSON-RPC batch (mixed notification + request -> 200 array; notification-only -> 202)
        let (s5, r5) = post_mcp_http(
            port,
            &token,
            &json!([
                { "jsonrpc": "2.0", "method": "notifications/initialized" },
                { "jsonrpc": "2.0", "id": 5, "method": "prompts/get", "params": { "name": "onboard-sources" } }
            ]),
        );
        assert_eq!(s5, 200);
        let batch = r5.as_array().expect("batch array");
        assert_eq!(batch.len(), 1);
        assert!(batch[0]["result"]["messages"][0]["content"]["text"]
            .as_str()
            .unwrap()
            .contains("keystave_list_sources"));

        // 6. Legacy write under `confirm_writes` over stateless HTTP returns readable `isError: true`
        //    (never `-32021` or `input_required`) and never writes to disk.
        let (s6, r6) = post_mcp_http(
            port,
            &token,
            &json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "keystave_upsert",
                    "arguments": {
                        "case_id": "new-case",
                        "nodes": [{ "id": "f-1", "kind": "fact", "content": "should be blocked" }]
                    }
                }
            }),
        );
        assert_eq!(s6, 200);
        assert!(r6.get("error").is_none());
        assert_eq!(r6["result"]["isError"], true);
        assert!(r6["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("confirm_writes"));
        assert!(!tmp.path().join(".keystave/cases/new-case.md").exists());
    }
}
