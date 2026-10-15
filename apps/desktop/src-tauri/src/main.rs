use std::env;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Result;
use keystone_core::{
    BranchWhatIfRequest, CaseMetaPatch, InvalidateRequest, UpsertCaseRequest, UpsertNodeInput,
    Vault,
};
use keystone_desktop_tauri::TauriHostBridge;
use serde_json::{json, Value};

const WORKBENCH_BUNDLE_JS: &str = include_str!("../../dist/workbench-bundle.js");

fn main() -> Result<()> {
    let args: Vec<String> = env::args().collect();
    let mut vault_path = PathBuf::from("./demo-vault");
    let mut port: u16 = 1420;
    let mut run_once = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--vault" if i + 1 < args.len() => {
                vault_path = PathBuf::from(&args[i + 1]);
                i += 2;
            }
            "--port" if i + 1 < args.len() => {
                port = args[i + 1].parse().unwrap_or(1420);
                i += 2;
            }
            "--once" => {
                run_once = true;
                i += 1;
            }
            _ => {
                i += 1;
            }
        }
    }

    ensure_rich_demo_vault(&vault_path)?;
    let bridge = Arc::new(TauriHostBridge::open_or_init(&vault_path, 1440, 900)?);

    if run_once {
        let summary = bridge.status_summary()?;
        println!(
            "✅ Keystone Obsidian Split IDE initialized on {:?}: {}",
            vault_path, summary
        );
        return Ok(());
    }

    let addr = format!("127.0.0.1:{port}");
    let listener = TcpListener::bind(&addr)?;
    println!("╔══════════════════════════════════════════════════════════════════════════╗");
    println!("║ 🟣 Keystone — Obsidian Split IDE (CodeMirror 6 + 120fps wgpu Graph)      ║");
    println!("╠══════════════════════════════════════════════════════════════════════════╣");
    println!("║ • Workbench URL : http://{addr:<46} ║");
    println!(
        "║ • Active Vault  : {:<54} ║",
        vault_path.display().to_string()
    );
    println!("║ • Editor Kernel : CodeMirror 6 (Live Preview Inline Pills + Cmd+K Weave) ║");
    println!("║ • Graph Engine  : Pure Rust wgpu (2D/2.5D/3D + Time-Travel Scrubber)     ║");
    println!("╚══════════════════════════════════════════════════════════════════════════╝");

    for stream in listener.incoming().flatten() {
        let bridge_clone = Arc::clone(&bridge);
        let _ = handle_http_connection(stream, &bridge_clone);
    }

    Ok(())
}

fn ensure_rich_demo_vault(vault_root: &Path) -> Result<()> {
    let is_new = !vault_root.join(".keystone").exists();
    let mut vault = if is_new {
        Vault::init(vault_root)?
    } else {
        Vault::open(vault_root)?
    };

    let ov = vault.overview()?;
    let has_demo_branch = ov.branches.iter().any(|b| b == "what-if/accept-offer");
    if !has_demo_branch {
        vault.upsert(
            &UpsertCaseRequest {
                case_id: "2025-w-partnership".to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some("2025 W 合伙立项与止损复盘".to_string()),
                    mode: Some("decision_os".to_string()),
                    track: Some("Core-Business".to_string()),
                    tags: Some(vec!["partnership".to_string(), "postmortem".to_string()]),
                    status: Some("active".to_string()),
                    summary: Some(
                        "演示双时态非破坏性证伪、级联 stale 污染传导与 what-if 反事实分支推演。"
                            .to_string(),
                    ),
                }),
                branch_id: "main".to_string(),
                section_heading: Some("立项与尽调脉络".to_string()),
                nodes: vec![
                    UpsertNodeInput {
                        id: "f-101".to_string(),
                        node_type: "fact".to_string(),
                        event_time: Some("2026-06-17".to_string()),
                        entities: vec!["W女士".to_string(), "老张".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-17".to_string()),
                        invalidated_at: None,
                        content: "与 @W女士 签署合作意向书，口头承诺月底前注入首期资金".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec!["#prin-001".to_string()],
                        falsifies: vec![],
                        supersedes: vec![],
                    },
                    UpsertNodeInput {
                        id: "n-301".to_string(),
                        node_type: "note".to_string(),
                        event_time: Some("2026-06-18".to_string()),
                        entities: vec!["W女士".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-18".to_string()),
                        invalidated_at: None,
                        content: "假说：@W女士 渠道资源真实可靠，可跳过书面止损协议先行垫资"
                            .to_string(),
                        causes: vec!["#f-101".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                    },
                    UpsertNodeInput {
                        id: "d-401".to_string(),
                        node_type: "decision".to_string(),
                        event_time: Some("2026-06-19".to_string()),
                        entities: vec!["W女士".to_string(), "老张".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-19".to_string()),
                        invalidated_at: None,
                        content: "决策：基于假说 #n-301 提前锁定算力并投入研发资源".to_string(),
                        causes: vec!["#n-301".to_string()],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                    },
                    UpsertNodeInput {
                        id: "f-102".to_string(),
                        node_type: "fact".to_string(),
                        event_time: Some("2026-06-26".to_string()),
                        entities: vec!["W女士".to_string()],
                        is_folded: Some(false),
                        recorded_at: Some("2026-06-26".to_string()),
                        invalidated_at: None,
                        content: "尽调发现 @W女士 核心资质造假且资金链已断裂".to_string(),
                        causes: vec![],
                        supports: vec![],
                        depends_on: vec![],
                        links: vec![],
                        falsifies: vec![],
                        supersedes: vec![],
                    },
                ],
            },
            "demo-seed",
        )?;

        vault.invalidate(
            &InvalidateRequest {
                case_id: "2025-w-partnership".to_string(),
                branch_id: "main".to_string(),
                target_node_id: "#n-301".to_string(),
                falsified_by_node_id: Some("#f-102".to_string()),
                invalidated_at: Some("2026-06-26".to_string()),
            },
            "demo-seed",
        )?;

        vault.branch_what_if(&BranchWhatIfRequest {
            branch_id: "what-if/accept-offer".to_string(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: "#f-101".to_string(),
            case_id: "2025-w-partnership".to_string(),
            title: "平行推演：强制执行 48h 止损与第三方共管账户".to_string(),
            hypothesis: "如果在立项初期强制执行 48h 止损与共管账户原则".to_string(),
            nodes: vec![
                UpsertNodeInput {
                    id: "w-01".to_string(),
                    node_type: "decision".to_string(),
                    event_time: Some("2026-06-18".to_string()),
                    entities: vec!["W女士".to_string(), "老张".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-18".to_string()),
                    invalidated_at: None,
                    content: "反事实决策：要求首期共管资金到账后再启动研发".to_string(),
                    causes: vec!["#f-101".to_string()],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec!["#prin-001".to_string()],
                    falsifies: vec![],
                    supersedes: vec![],
                },
                UpsertNodeInput {
                    id: "w-02".to_string(),
                    node_type: "outcome".to_string(),
                    event_time: Some("2026-06-25".to_string()),
                    entities: vec!["老张".to_string()],
                    is_folded: Some(false),
                    recorded_at: Some("2026-06-25".to_string()),
                    invalidated_at: None,
                    content: "反事实结果：零资金损失识破空手套白狼并全身而退".to_string(),
                    causes: vec!["#w-01".to_string()],
                    supports: vec![],
                    depends_on: vec![],
                    links: vec![],
                    falsifies: vec![],
                    supersedes: vec![],
                },
            ],
        })?;
    }
    Ok(())
}

fn handle_http_connection(mut stream: TcpStream, bridge: &TauriHostBridge) -> Result<()> {
    let mut buf = [0u8; 131072];
    let n = stream.read(&mut buf)?;
    if n == 0 {
        return Ok(());
    }
    let req_str = String::from_utf8_lossy(&buf[..n]);
    let first_line = req_str.lines().next().unwrap_or("");

    if first_line.starts_with("POST /api/ipc") {
        let body_start = req_str
            .find("\r\n\r\n")
            .map(|idx| idx + 4)
            .or_else(|| req_str.find("\n\n").map(|idx| idx + 2))
            .unwrap_or(req_str.len());
        let body = &req_str[body_start..];
        let parsed: Value = serde_json::from_str(body).unwrap_or_else(|_| json!({}));
        let cmd = parsed
            .get("command")
            .and_then(|v| v.as_str())
            .unwrap_or("snapshot_state");
        let payload = parsed.get("payload").cloned().unwrap_or_else(|| json!({}));

        let _ = bridge.dispatch_ipc_command(cmd, payload);
        let snap = bridge.dispatch_ipc_command("snapshot_state", json!({}))?;
        let resp_body = serde_json::to_string(&snap)?;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\n\r\n{}",
            resp_body.len(),
            resp_body
        );
        stream.write_all(resp.as_bytes())?;
    } else if first_line.starts_with("GET /workbench-bundle.js") {
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/javascript; charset=utf-8\r\nContent-Length: {}\r\n\r\n{}",
            WORKBENCH_BUNDLE_JS.len(),
            WORKBENCH_BUNDLE_JS
        );
        stream.write_all(resp.as_bytes())?;
    } else {
        let html = OBSIDIAN_SPLIT_IDE_HTML;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\r\n{}",
            html.len(),
            html
        );
        stream.write_all(resp.as_bytes())?;
    }
    Ok(())
}

const OBSIDIAN_SPLIT_IDE_HTML: &str = r#"<!DOCTYPE html>
<html lang="zh-CN" data-theme="tva_timeline">
<head>
<meta charset="utf-8" />
<title>Keystone — Bi-Temporal Markdown &amp; Causal Graph IDE</title>
<style>
  :root {
    --bg-app: #09090B;
    --bg-sidebar: #0C0C0F;
    --bg-pane: #0D0D11;
    --bg-surface: #131318;
    --bg-elevated: #18181F;
    --bg-hover: rgba(255, 255, 255, 0.045);
    --bg-active: rgba(99, 102, 241, 0.14);
    --border-hairline: rgba(255, 255, 255, 0.07);
    --border-strong: rgba(255, 255, 255, 0.13);
    --accent-indigo: #6366F1;
    --accent-indigo-soft: rgba(99, 102, 241, 0.22);
    --accent-emerald: #10B981;
    --accent-amber: #F59E0B;
    --accent-rose: #F43F5E;
    --accent-sky: #38BDF8;
    --text-primary: #F4F4F6;
    --text-secondary: #A1A1AA;
    --text-muted: #71717A;
    --text-faint: #52525B;
    --font-sans: -apple-system, BlinkMacSystemFont, "Inter", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", sans-serif;
    --font-mono: "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, monospace;
  }

  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: var(--bg-app);
    color: var(--text-primary);
    height: 100vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    font-family: var(--font-sans);
    -webkit-font-smoothing: antialiased;
    letter-spacing: -0.008em;
  }

  .ks-svg-icon {
    display: inline-block;
    vertical-align: -2px;
    flex-shrink: 0;
  }

  /* ── Top Linear / Obsidian Minimal Command Bar ── */
  .obsidian-topbar {
    height: 38px;
    background: var(--bg-app);
    border-bottom: 1px solid var(--border-hairline);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 12px;
    font-size: 12px;
    user-select: none;
  }
  .topbar-left, .topbar-right { display: flex; align-items: center; gap: 8px; }
  .brand-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: 600;
    font-size: 12px;
    color: var(--text-primary);
    padding: 3px 8px;
    border-radius: 5px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid var(--border-hairline);
  }
  .brand-pill svg { color: #818CF8; }

  .ks-btn, select.ks-select {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: var(--bg-surface);
    color: var(--text-secondary);
    border: 1px solid var(--border-hairline);
    padding: 4px 9px;
    border-radius: 5px;
    font-size: 11.5px;
    font-family: var(--font-sans);
    font-weight: 500;
    cursor: pointer;
    transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
  }
  .ks-btn:hover, select.ks-select:hover {
    background: var(--bg-elevated);
    color: var(--text-primary);
    border-color: var(--border-strong);
  }
  .ks-btn.active {
    background: var(--bg-active);
    color: #E0E7FF;
    border-color: rgba(99, 102, 241, 0.45);
    font-weight: 600;
  }
  .ks-btn.cmdk-trigger {
    background: rgba(99, 102, 241, 0.12);
    border-color: rgba(99, 102, 241, 0.35);
    color: #C7D2FE;
  }
  .ks-btn.cmdk-trigger:hover {
    background: rgba(99, 102, 241, 0.2);
    color: #EEF2FF;
  }
  .kbd-hint {
    font-family: var(--font-mono);
    font-size: 10px;
    padding: 1px 4px;
    border-radius: 3px;
    background: rgba(255, 255, 255, 0.06);
    color: var(--text-muted);
  }
  .save-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-muted);
    font-size: 11px;
    padding-left: 4px;
  }
  .cursor-link-indicator {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-secondary);
    background: var(--bg-surface);
    border: 1px solid var(--border-hairline);
    padding: 3px 8px;
    border-radius: 4px;
  }

  /* ── Main 4-Track Split Workspace (Ribbon | Sidebar | Editor | Resizer | Graph) ── */
  .obsidian-workspace {
    flex: 1;
    display: grid;
    grid-template-columns: 40px 248px minmax(360px, 1fr) 5px minmax(380px, 1.08fr);
    overflow: hidden;
  }

  /* Column 0: Monochrome Icon Ribbon */
  .obsidian-ribbon {
    background: var(--bg-app);
    border-right: 1px solid var(--border-hairline);
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 10px 0;
    gap: 8px;
    color: var(--text-muted);
  }
  .ribbon-icon {
    width: 28px;
    height: 28px;
    border-radius: 5px;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    color: var(--text-muted);
    transition: all 0.12s ease;
  }
  .ribbon-icon:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .ribbon-icon.active {
    background: var(--bg-active);
    color: #A5B4FC;
  }

  /* Column 1: Left Vault Explorer Sidebar */
  .obsidian-sidebar {
    background: var(--bg-sidebar);
    border-right: 1px solid var(--border-hairline);
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    padding: 10px 8px;
    gap: 16px;
  }
  .sidebar-section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.05em;
    color: var(--text-muted);
    text-transform: uppercase;
    margin-bottom: 6px;
    padding: 0 6px;
  }
  .sidebar-header-label {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  #vault-file-list { list-style: none; display: flex; flex-direction: column; gap: 2px; }
  .tree-item {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 6px 8px;
    border-radius: 5px;
    cursor: pointer;
    color: var(--text-secondary);
    border: 1px solid transparent;
    transition: background 0.1s ease;
  }
  .tree-item:hover {
    background: var(--bg-hover);
    color: var(--text-primary);
  }
  .tree-item.active {
    background: rgba(99, 102, 241, 0.11);
    color: var(--text-primary);
    border-color: rgba(99, 102, 241, 0.28);
  }
  .tree-icon { color: var(--text-muted); margin-top: 1px; }
  .tree-item.active .tree-icon { color: #818CF8; }
  .tree-meta { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .tree-title {
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tree-path {
    font-size: 10px;
    color: var(--text-faint);
    font-family: var(--font-mono);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .entity-chips-wrap { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 4px; }
  .entity-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: var(--bg-surface);
    color: var(--text-secondary);
    border: 1px solid var(--border-hairline);
    border-radius: 4px;
    padding: 2.5px 7px;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.12s ease;
  }
  .entity-chip:hover {
    border-color: rgba(56, 189, 248, 0.4);
    color: #E0F2FE;
  }
  .entity-chip.active {
    background: rgba(56, 189, 248, 0.16);
    color: #7DD3FC;
    border-color: rgba(56, 189, 248, 0.55);
  }

  #sidebar-mutation-list { list-style: none; display: flex; flex-direction: column; gap: 5px; padding: 0 2px; }
  .mutation-card {
    background: var(--bg-surface);
    border: 1px solid var(--border-hairline);
    border-radius: 5px;
    padding: 6px 8px;
    font-size: 11px;
  }
  .mut-summary { color: var(--text-secondary); margin-bottom: 5px; line-height: 1.35; }
  .mut-meta { display: flex; justify-content: space-between; align-items: center; color: var(--text-faint); font-size: 10px; font-family: var(--font-mono); }
  .mut-undo-btn {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    background: rgba(255, 255, 255, 0.04);
    color: var(--text-secondary);
    border: 1px solid var(--border-hairline);
    border-radius: 4px;
    padding: 1.5px 6px;
    font-size: 10px;
    cursor: pointer;
  }
  .mut-undo-btn:hover {
    background: rgba(244, 63, 94, 0.15);
    color: #FDA4AF;
    border-color: rgba(244, 63, 94, 0.35);
  }

  /* ── Column 2: Obsidian 1.5+ Properties Header + CodeMirror 6 Body Editor ── */
  .obsidian-editor-pane {
    display: flex;
    flex-direction: column;
    background: var(--bg-pane);
    position: relative;
    overflow: hidden;
  }
  .pane-tab-bar {
    height: 34px;
    background: var(--bg-sidebar);
    border-bottom: 1px solid var(--border-hairline);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 10px;
    font-size: 11.5px;
    flex-shrink: 0;
  }
  .editor-tab {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 100%;
    padding: 0 10px;
    border-bottom: 1.5px solid var(--accent-indigo);
    font-family: var(--font-mono);
    font-size: 11.5px;
    color: var(--text-primary);
  }
  .tab-meta-group { display: flex; align-items: center; gap: 6px; }

  /* Obsidian 1.5+ Document Header & Structured Properties Panel */
  .obsidian-doc-header {
    padding: 16px 24px 10px 24px;
    border-bottom: 1px solid var(--border-hairline);
    background: rgba(12, 12, 15, 0.55);
    flex-shrink: 0;
  }
  .doc-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 10px;
  }
  .obs-doc-title {
    font-size: 19px;
    font-weight: 650;
    color: var(--text-primary);
    letter-spacing: -0.02em;
    line-height: 1.25;
  }
  .obs-properties-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
    gap: 4px 14px;
    font-size: 11.5px;
  }
  .obs-prop-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 24px;
    padding: 2px 4px;
    border-radius: 4px;
  }
  .obs-prop-row:hover { background: var(--bg-hover); }
  .obs-prop-summary-row { grid-column: 1 / -1; }
  .obs-prop-key {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-muted);
    min-width: 68px;
    font-size: 11px;
  }
  .obs-prop-val {
    color: var(--text-secondary);
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
  }
  .obs-prop-mono { font-family: var(--font-mono); font-size: 11px; color: #D4D4D8; }
  .obs-prop-summary { color: var(--text-secondary); font-size: 11.5px; }
  .obs-status-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 1px 7px;
    border-radius: 999px;
    font-size: 10.5px;
    font-family: var(--font-mono);
    background: rgba(16, 185, 129, 0.12);
    color: #6EE7B7;
    border: 1px solid rgba(16, 185, 129, 0.28);
  }
  .obs-status-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #10B981;
  }
  .obs-tag-pill {
    background: rgba(255, 255, 255, 0.05);
    border: 1px solid var(--border-hairline);
    color: var(--text-secondary);
    padding: 0.5px 6px;
    border-radius: 4px;
    font-size: 10.5px;
    font-family: var(--font-mono);
  }
  .obs-raw-yaml-pre {
    display: none;
    margin-top: 8px;
    padding: 8px 10px;
    background: #09090B;
    border: 1px solid var(--border-hairline);
    border-radius: 5px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-muted);
    white-space: pre-wrap;
  }
  .obs-raw-yaml-pre.open { display: block; }

  /* CodeMirror 6 Body Host */
  #cm6-editor-host {
    flex: 1;
    overflow: auto;
    font-size: 13.5px;
  }
  .cm-editor { height: 100%; background: var(--bg-pane) !important; color: var(--text-primary) !important; }
  .cm-scroller {
    font-family: var(--font-mono) !important;
    line-height: 1.78 !important;
    padding: 12px 10px 36px 4px;
  }
  .cm-gutters {
    background: var(--bg-pane) !important;
    border-right: 1px solid rgba(255, 255, 255, 0.03) !important;
    color: #3F3F46 !important;
    font-size: 11px;
    padding-right: 6px;
  }
  .cm-activeLine { background: rgba(255, 255, 255, 0.025) !important; }
  .cm-cursor { border-left: 1.5px solid #818CF8 !important; }
  .cm-ks-indented-edge-line {
    border-left: 1px dashed rgba(255, 255, 255, 0.1);
    margin-left: 6px;
  }

  /* Keystone CodeMirror 6 Linear-Grade Semantic Pill Badges (Zero Emoji) */
  .cm-ks-pill {
    display: inline-flex;
    align-items: center;
    padding: 0.5px 6px;
    margin: 0 2px;
    border-radius: 4px;
    font-size: 11px;
    font-weight: 550;
    font-family: var(--font-mono);
    cursor: pointer;
    vertical-align: baseline;
    line-height: 1.45;
  }
  .cm-ks-node_type {
    background: rgba(161, 161, 170, 0.12);
    color: #D4D4D8;
    border: 1px solid rgba(161, 161, 170, 0.25);
  }
  .cm-ks-type-fact {
    background: rgba(16, 185, 129, 0.12);
    color: #6EE7B7;
    border-color: rgba(16, 185, 129, 0.3);
  }
  .cm-ks-type-note, .cm-ks-type-idea {
    background: rgba(56, 189, 248, 0.12);
    color: #7DD3FC;
    border-color: rgba(56, 189, 248, 0.3);
  }
  .cm-ks-type-decision {
    background: rgba(168, 85, 247, 0.14);
    color: #D8B4FE;
    border-color: rgba(168, 85, 247, 0.32);
  }
  .cm-ks-node_id {
    background: rgba(245, 158, 11, 0.12);
    color: #FCD34D;
    border: 1px solid rgba(245, 158, 11, 0.3);
  }
  .cm-ks-status_falsified {
    background: rgba(244, 63, 94, 0.15);
    color: #FDA4AF;
    border: 1px solid rgba(244, 63, 94, 0.4);
  }
  .cm-ks-status_stale {
    background: rgba(245, 158, 11, 0.15);
    color: #FDE047;
    border: 1px solid rgba(245, 158, 11, 0.4);
  }
  .cm-ks-date_tag {
    background: rgba(255, 255, 255, 0.045);
    color: #A1A1AA;
    border: 1px solid rgba(255, 255, 255, 0.07);
  }
  .cm-ks-entity_tag {
    background: rgba(56, 189, 248, 0.11);
    color: #7DD3FC;
    border: 1px solid rgba(56, 189, 248, 0.26);
  }
  .cm-ks-edge_positive {
    background: rgba(16, 185, 129, 0.11);
    color: #6EE7B7;
    border: 1px solid rgba(16, 185, 129, 0.28);
  }
  .cm-ks-edge_negative {
    background: rgba(244, 63, 94, 0.14);
    color: #FDA4AF;
    border: 1px solid rgba(244, 63, 94, 0.35);
  }

  @keyframes ksBreathingGlow {
    0% { background-color: rgba(16, 185, 129, 0.24); }
    50% { background-color: rgba(99, 102, 241, 0.14); }
    100% { background-color: rgba(16, 185, 129, 0.05); }
  }
  .cm-ks-ai-woven-line {
    animation: ksBreathingGlow 3.2s ease-in-out infinite;
    border-left: 2px solid #10B981 !important;
  }

  /* Inline Cmd+K Copilot Floating Palette */
  .inline-cmdk-overlay {
    position: absolute;
    top: 46px;
    left: 50%;
    transform: translateX(-50%);
    width: min(560px, 92%);
    background: #14141B;
    border: 1px solid rgba(99, 102, 241, 0.45);
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.75);
    border-radius: 8px;
    padding: 12px 14px;
    z-index: 50;
    display: none;
    flex-direction: column;
    gap: 8px;
  }
  .inline-cmdk-overlay.open { display: flex; }
  .cmdk-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 11.5px;
    color: #C7D2FE;
    font-weight: 500;
  }
  .cmdk-input-row { display: flex; gap: 8px; }
  .cmdk-input-row input {
    flex: 1;
    background: #09090B;
    color: var(--text-primary);
    border: 1px solid var(--border-strong);
    border-radius: 5px;
    padding: 7px 10px;
    font-size: 12.5px;
    font-family: var(--font-sans);
    outline: none;
  }
  .cmdk-input-row input:focus { border-color: var(--accent-indigo); }
  .cmdk-submit-btn {
    background: var(--accent-indigo);
    color: #fff;
    border: none;
    border-radius: 5px;
    padding: 0 13px;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }

  /* ── Column 3: Draggable Split Resizer ── */
  .split-resizer {
    background: var(--bg-app);
    border-left: 1px solid var(--border-hairline);
    cursor: col-resize;
    transition: background 0.15s ease;
  }
  .split-resizer:hover, .split-resizer.dragging {
    background: var(--accent-indigo);
  }

  /* ── Column 4: Right Heptabase Card Whiteboard + Aeon Timeline Ruler ── */
  .obsidian-graph-pane {
    display: flex;
    flex-direction: column;
    background: #09090B;
    position: relative;
    overflow: hidden;
  }
  .graph-pane-title {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-weight: 550;
    color: var(--text-secondary);
  }
  .graph-canvas-wrap { flex: 1; position: relative; width: 100%; height: 100%; overflow: hidden; }
  #bitemporal-graph-canvas { width: 100%; height: 100%; display: block; cursor: grab; }
  #bitemporal-graph-canvas:active { cursor: grabbing; }

  /* Floating Bottom-Right Canvas Zoom Pill (Heptabase / Affine style) */
  .canvas-zoom-hud {
    position: absolute;
    bottom: 12px;
    right: 12px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: rgba(19, 19, 24, 0.9);
    border: 1px solid var(--border-hairline);
    border-radius: 6px;
    padding: 3px 6px;
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--text-secondary);
  }

  #wgpu-telemetry-bar {
    position: absolute;
    top: 10px;
    left: 12px;
    background: rgba(15, 15, 20, 0.88);
    border: 1px solid var(--border-hairline);
    border-radius: 5px;
    padding: 4px 9px;
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 11px;
    font-family: var(--font-mono);
    color: var(--text-muted);
    pointer-events: none;
  }
  .telemetry-chip { display: inline-flex; align-items: center; gap: 4px; color: var(--text-secondary); }
  .telemetry-muted { color: var(--text-muted); }
  .restored-pill { color: #34D399; font-weight: 600; }

  .graph-legend-bar {
    position: absolute;
    bottom: 12px;
    left: 12px;
    background: rgba(15, 15, 20, 0.88);
    border: 1px solid var(--border-hairline);
    border-radius: 5px;
    padding: 4px 9px;
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 10.5px;
    color: var(--text-muted);
    pointer-events: none;
  }
  .legend-dot {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    margin-right: 4px;
  }

  /* Aeon Timeline Precision Bottom Dock */
  .aeon-scrubber-dock {
    background: var(--bg-sidebar);
    border-top: 1px solid var(--border-hairline);
    padding: 6px 14px 8px 14px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    flex-shrink: 0;
  }
  .aeon-scrubber-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    font-size: 11px;
  }
  .aeon-scrubber-title {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--text-secondary);
    font-weight: 500;
  }
  .aeon-scrubber-controls {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .aeon-scrubber-controls input[type="range"] {
    flex: 1;
    accent-color: var(--accent-indigo);
    height: 4px;
    cursor: pointer;
  }
  #time-scrubber-label {
    min-width: 104px;
    text-align: right;
    font-family: var(--font-mono);
    font-size: 11px;
    color: #FBBF24;
    font-weight: 600;
  }
  .aeon-timeline-ticks {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: 4px;
    padding-top: 2px;
  }
  .aeon-tick-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 3px 4px;
    border-radius: 4px;
    cursor: pointer;
    border: 1px solid transparent;
    transition: all 0.12s ease;
  }
  .aeon-tick-item:hover { background: var(--bg-hover); }
  .aeon-tick-item.active {
    background: rgba(99, 102, 241, 0.14);
    border-color: rgba(99, 102, 241, 0.38);
  }
  .aeon-tick-pip {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--text-faint);
  }
  .aeon-tick-item.passed .aeon-tick-pip { background: #818CF8; }
  .aeon-tick-item.active .aeon-tick-pip { background: #FBBF24; transform: scale(1.25); }
  .aeon-tick-date {
    font-family: var(--font-mono);
    font-size: 10px;
    color: var(--text-secondary);
  }
  .aeon-tick-sub {
    font-size: 9.5px;
    color: var(--text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
</style>
</head>
<body>
  <!-- Top Linear / Obsidian Minimal Bar -->
  <header class="obsidian-topbar">
    <div class="topbar-left">
      <span class="brand-pill">
        <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>
        <span>Keystone</span>
      </span>
      <button class="ks-btn cmdk-trigger" id="open-cmdk-btn">
        <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>
        <span>Inline AI Weave</span>
        <span class="kbd-hint">⌘K</span>
      </button>
      <span id="save-status-badge" class="save-badge">Synced (.md ⇄ SQLite)</span>
    </div>
    <div class="topbar-right">
      <span id="cursor-node-indicator" class="cursor-link-indicator">Cursor ⇄ Graph Linked</span>
      <select class="ks-select" id="branch-select" title="Switch Counterfactual Branch">
        <option value="main">branch: main</option>
        <option value="what-if/accept-offer">branch: what-if/accept-offer</option>
      </select>
      <select class="ks-select" id="theme-select" title="Switch Canvas Theme">
        <option value="tva_timeline">Theme: Linear Zinc</option>
        <option value="blueprint_cad">Theme: Blueprint CAD</option>
        <option value="outer_wilds_stars">Theme: Deep Space</option>
      </select>
      <button class="ks-btn" id="top-undo-btn" title="Undo Last Mutation">
        <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>
        <span>Undo</span>
      </button>
    </div>
  </header>

  <!-- Main 4-Track Split IDE Workspace -->
  <main class="obsidian-workspace" id="obsidian-workspace">
    <!-- Far-Left Monochrome SVG Icon Ribbon -->
    <nav class="obsidian-ribbon">
      <div class="ribbon-icon active" title="Vault Explorer">
        <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
      </div>
      <div class="ribbon-icon" title="Split Editor &amp; Heptabase Whiteboard">
        <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/></svg>
      </div>
      <div class="ribbon-icon" title="Inline Cmd+K AI Weave" onclick="document.getElementById('open-cmdk-btn').click()">
        <svg class="ks-svg-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/></svg>
      </div>
    </nav>

    <!-- Left Sidebar: Vault File Tree, @Entity Filter, & Mutation Log -->
    <aside class="obsidian-sidebar">
      <section>
        <div class="sidebar-section-header">
          <span class="sidebar-header-label">
            <svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>
            <span>Vault Files</span>
          </span>
          <button class="ks-btn" id="new-case-btn" style="padding:1px 6px;font-size:10.5px">+ New</button>
        </div>
        <ul id="vault-file-list"></ul>
      </section>

      <section>
        <div class="sidebar-section-header">
          <span class="sidebar-header-label">
            <svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
            <span>Entity Threads</span>
          </span>
        </div>
        <div class="entity-chips-wrap" id="sidebar-entity-list"></div>
      </section>

      <section style="flex:1">
        <div class="sidebar-section-header">
          <span class="sidebar-header-label">
            <svg class="ks-svg-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            <span>Mutation Log</span>
          </span>
        </div>
        <ul id="sidebar-mutation-list"></ul>
      </section>
    </aside>

    <!-- Center Pane: Obsidian 1.5+ Properties Panel + Clean CodeMirror 6 Body Editor -->
    <section class="obsidian-editor-pane">
      <div class="pane-tab-bar">
        <div class="editor-tab">
          <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>
          <span id="active-tab-filename">cases/2025-w-partnership.md</span>
        </div>
        <div class="tab-meta-group">
          <button class="ks-btn" id="toggle-raw-yaml-btn" title="Toggle Raw YAML Frontmatter">&lt;/&gt; YAML</button>
          <button class="ks-btn active" id="toggle-live-preview-btn">Live Preview</button>
        </div>
      </div>

      <!-- Obsidian 1.5+ Document Title & Properties Grid -->
      <div class="obsidian-doc-header" id="obsidian-doc-header">
        <div class="doc-title-row">
          <h1 class="obs-doc-title" id="obs-doc-title">2025 W 合伙立项与止损复盘</h1>
        </div>
        <div class="obs-properties-grid" id="obs-properties-grid"></div>
        <pre class="obs-raw-yaml-pre" id="obs-raw-yaml-pre"></pre>
      </div>

      <!-- Inline Cmd+K Copilot Floating Modal -->
      <div class="inline-cmdk-overlay" id="inline-cmdk-modal">
        <div class="cmdk-header">
          <span>Inline AI Weave — 自动归类 Fact / Note / Decision 并无损织入当前 Markdown</span>
          <button class="ks-btn" id="close-cmdk-btn" style="padding:1px 6px">Esc</button>
        </div>
        <form class="cmdk-input-row" id="inline-cmdk-form">
          <input type="text" id="inline-cmdk-input" placeholder="输入自然语言（例如：2026-06-28 和 @老张 复盘后决定启动二期审计，由 #f-102 触发）..." />
          <button type="submit" class="cmdk-submit-btn">Weave ↵</button>
        </form>
      </div>

      <!-- CodeMirror 6 Mount Container (Clean Body Only) -->
      <div id="cm6-editor-host"></div>
    </section>

    <!-- Draggable Split Resizer -->
    <div class="split-resizer" id="split-resizer" title="Drag to resize Editor / Whiteboard split"></div>

    <!-- Right Split Pane: Heptabase Card Whiteboard + Aeon Timeline Precision Ruler -->
    <section class="obsidian-graph-pane">
      <div class="pane-tab-bar">
        <div class="graph-pane-title">
          <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="6" r="3"/><circle cx="12" cy="18" r="3"/><path d="M8.5 7.5 10.5 15.5"/><path d="M15.5 7.5 13.5 15.5"/></svg>
          <span>Heptabase Causal Whiteboard</span>
        </div>
        <div style="display:flex;gap:5px">
          <button class="ks-btn" id="dim-btn-2d">2D Blueprint</button>
          <button class="ks-btn active" id="dim-btn-2.5d">2.5D Sandbox</button>
          <button class="ks-btn" id="dim-btn-3d">3D Corridor</button>
        </div>
      </div>

      <div class="graph-canvas-wrap">
        <canvas id="bitemporal-graph-canvas"></canvas>
        <div id="wgpu-telemetry-bar">Initializing whiteboard...</div>
        <div class="graph-legend-bar">
          <span><i class="legend-dot" style="background:#10B981"></i>Active</span>
          <span><i class="legend-dot" style="background:#F59E0B"></i>Stale (Tainted)</span>
          <span><i class="legend-dot" style="background:#F43F5E"></i>Falsified</span>
          <span><i class="legend-dot" style="background:#38BDF8"></i>What-If Branch</span>
          <span style="color:var(--text-faint)">· Click card to jump to Markdown line</span>
        </div>
        <div class="canvas-zoom-hud">
          <span id="canvas-zoom-label">100%</span>
          <button class="ks-btn" id="canvas-fit-btn" style="padding:1px 6px;font-size:10.5px">Reset View</button>
        </div>
      </div>

      <!-- Aeon Timeline Precision Ruler & Time-Travel Scrubber -->
      <div class="aeon-scrubber-dock">
        <div class="aeon-scrubber-top">
          <span class="aeon-scrubber-title">
            <svg class="ks-svg-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            <span>Aeon Bi-Temporal Scrubber</span>
          </span>
          <div class="aeon-scrubber-controls">
            <input type="range" id="time-scrubber-input" min="0" max="5" value="5" />
            <span id="time-scrubber-label">LIVE (Now)</span>
          </div>
        </div>
        <div class="aeon-timeline-ticks" id="aeon-timeline-ticks"></div>
      </div>
    </section>
  </main>

  <script src="/workbench-bundle.js"></script>
</body>
</html>
"#;
