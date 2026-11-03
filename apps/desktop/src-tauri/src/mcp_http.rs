//! Loopback MCP-over-HTTP endpoint for external agents (`POST /api/mcp`).
//!
//! The workbench UI and its IPC never travel over TCP (Tauri serves them on `tauri://localhost`),
//! so this listener exposes exactly one route and refuses anything a web page could forge:
//! * `Host` must be a loopback name on the bound port, which defeats DNS rebinding;
//! * any `Origin` header is rejected, because browsers attach one to every cross-site request
//!   while MCP clients do not;
//! * `Authorization: Bearer <token>` must match `[mcp] http_token` in the vault's
//!   gitignored `.keystave/config.toml` (next to the BYOK keys).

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
/// Where 0.1 stored the token before it moved into `config.toml`; migrated and removed on launch.
const LEGACY_TOKEN_FILE_REL: &str = ".keystave/mcp-http-token";
const MAX_REQUEST_BYTES: usize = 8 * 1024 * 1024;

/// Reads `[mcp] http_token` from the vault's gitignored `.keystave/config.toml`, creating it on
/// first use (adopting a token from the legacy `.keystave/mcp-http-token` file if present).
pub fn load_or_create_access_token(vault_root: &Path) -> Result<String> {
    if let Some(token) = Vault::read_mcp_http_token_from_root(vault_root) {
        return Ok(token);
    }
    let legacy_path = vault_root.join(LEGACY_TOKEN_FILE_REL);
    let token = std::fs::read_to_string(&legacy_path)
        .ok()
        .map(|raw| raw.trim().to_string())
        .filter(|t| t.len() >= 32)
        .unwrap_or_else(|| {
            format!(
                "ks_{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            )
        });
    Vault::write_mcp_http_token_to_root(vault_root, &token).with_context(|| {
        format!(
            "storing [mcp] http_token in {}",
            config_file_path(vault_root).display()
        )
    })?;
    let _ = std::fs::remove_file(&legacy_path);
    Ok(token)
}

pub fn config_file_path(vault_root: &Path) -> PathBuf {
    vault_root.join(".keystave").join("config.toml")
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
            return HttpResponse::error(405, "Method Not Allowed", "use POST");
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
        let result = self
            .bridge
            .dispatch_ipc_command(
                "dispatch_builtin_mcp_rpc",
                json!({ "agent_name": "mcp:http-client", "rpc": rpc }),
            )
            .unwrap_or_else(|e| json!({ "error": e.to_string() }));
        (self.on_rpc)();
        let rpc_response = result.get("rpc_response").cloned().unwrap_or(result);
        HttpResponse::json(200, "OK", &rpc_response)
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
}

fn read_http_request(stream: &mut TcpStream) -> Result<Option<HttpRequest>> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut buf = Vec::with_capacity(8192);
    let mut chunk = [0u8; 8192];
    let mut header_end: Option<usize> = None;
    let mut content_length: usize = 0;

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
                content_length = parse_headers(&buf[..end])
                    .get("content-length")
                    .and_then(|v| v.parse().ok())
                    .unwrap_or(0);
            }
        }
        if let Some(end) = header_end {
            if buf.len() >= end + content_length {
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
    let body_end = (end + content_length).min(buf.len());
    Ok(Some(HttpRequest {
        method,
        path,
        headers: parse_headers(&buf[..end]),
        body: buf[end..body_end].to_vec(),
    }))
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
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        response.status,
        response.reason,
        response.body.len()
    );
    for (name, value) in &response.extra_headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    stream.write_all(&response.body)?;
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
        assert_eq!(srv.respond(&req).status, 405);
    }

    #[test]
    fn access_token_lives_in_config_toml_and_survives_router_writes() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let first = load_or_create_access_token(tmp.path()).expect("token");
        let second = load_or_create_access_token(tmp.path()).expect("token again");
        assert_eq!(first, second);
        assert!(first.starts_with("ks_") && first.len() == 67);
        let raw = std::fs::read_to_string(config_file_path(tmp.path())).expect("config");
        assert!(raw.contains("[mcp]") && raw.contains(&first), "{raw}");

        // Saving BYOK settings rewrites config.toml; the token must survive it.
        Vault::write_router_config_to_root(
            tmp.path(),
            &VaultSection::default(),
            &RouterSection {
                api_key: "sk-test".into(),
                ..RouterSection::default()
            },
        )
        .expect("router write");
        assert_eq!(
            Vault::read_mcp_http_token_from_root(tmp.path()).as_deref(),
            Some(first.as_str())
        );
    }

    #[test]
    fn legacy_token_file_is_migrated_into_config_toml() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let legacy = tmp.path().join(LEGACY_TOKEN_FILE_REL);
        std::fs::create_dir_all(legacy.parent().expect("parent")).expect("mkdir");
        let old = "ks_0123456789abcdef0123456789abcdef0123456789abcdef";
        std::fs::write(&legacy, old).expect("legacy token");

        assert_eq!(load_or_create_access_token(tmp.path()).expect("token"), old);
        assert!(
            !legacy.exists(),
            "legacy token file must be removed after migration"
        );
        assert_eq!(
            Vault::read_mcp_http_token_from_root(tmp.path()).as_deref(),
            Some(old)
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
}
