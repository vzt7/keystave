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
<title>Keystone — Obsidian Split IDE (CodeMirror 6 + Bi-Temporal Graph)</title>
<style>
  :root {
    --bg-primary: #16161e;
    --bg-secondary: #11111b;
    --bg-sidebar: #13141c;
    --bg-elevated: #1e1e2e;
    --border-subtle: rgba(255, 255, 255, 0.08);
    --border-active: rgba(139, 92, 246, 0.55);
    --accent-purple: #8B5CF6;
    --accent-gold: #F59E0B;
    --accent-crimson: #F43F5E;
    --accent-cyan: #22D3EE;
    --text-normal: #E2E8F0;
    --text-muted: #94A3B8;
    --text-faint: #64748B;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    background: var(--bg-primary);
    color: var(--text-normal);
    height: 100vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", sans-serif;
  }

  /* Obsidian Top Title & Action Bar */
  .obsidian-topbar {
    height: 40px;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border-subtle);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 14px;
    font-size: 12.5px;
    user-select: none;
  }
  .topbar-left, .topbar-right { display: flex; align-items: center; gap: 10px; }
  .brand-pill {
    display: inline-flex; align-items: center; gap: 6px;
    font-weight: 600; color: #F8FAFC;
    background: rgba(139, 92, 246, 0.16);
    border: 1px solid rgba(139, 92, 246, 0.4);
    padding: 3px 9px; border-radius: 6px;
  }
  .ks-btn, select.ks-select {
    background: var(--bg-elevated);
    color: var(--text-normal);
    border: 1px solid var(--border-subtle);
    padding: 4px 10px;
    border-radius: 5px;
    font-size: 12px;
    cursor: pointer;
    transition: all 0.15s ease;
  }
  .ks-btn:hover { border-color: rgba(255,255,255,0.22); }
  .ks-btn.active {
    background: var(--accent-purple);
    color: #fff;
    border-color: var(--accent-purple);
    font-weight: 600;
  }
  .ks-btn.cmdk-trigger {
    background: rgba(245, 158, 11, 0.16);
    border-color: rgba(245, 158, 11, 0.45);
    color: #FCD34D;
    font-weight: 600;
  }

  /* Main 3-Column Obsidian Split Workspace */
  .obsidian-workspace {
    flex: 1;
    display: grid;
    grid-template-columns: 42px 250px 1fr 1fr;
    overflow: hidden;
  }

  /* Column 0: Narrow Left Icon Ribbon */
  .obsidian-ribbon {
    background: var(--bg-secondary);
    border-right: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 10px 0;
    gap: 14px;
    color: var(--text-muted);
    font-size: 16px;
  }
  .ribbon-icon {
    width: 28px; height: 28px; border-radius: 6px;
    display: flex; align-items: center; justify-content: center;
    cursor: pointer;
  }
  .ribbon-icon.active, .ribbon-icon:hover {
    background: rgba(139, 92, 246, 0.2);
    color: #fff;
  }

  /* Column 1: Vault Explorer & Activity Sidebar */
  .obsidian-sidebar {
    background: var(--bg-sidebar);
    border-right: 1px solid var(--border-subtle);
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    padding: 10px;
    gap: 16px;
  }
  .sidebar-section-header {
    display: flex; align-items: center; justify-content: space-between;
    font-size: 11px; font-weight: 700; letter-spacing: 0.06em;
    color: var(--text-faint); text-transform: uppercase;
    margin-bottom: 6px; padding: 0 4px;
  }
  #vault-file-list { list-style: none; display: flex; flex-direction: column; gap: 3px; }
  .tree-item {
    display: flex; align-items: center; gap: 8px;
    padding: 6px 8px; border-radius: 6px; cursor: pointer;
    font-size: 12.5px; color: var(--text-muted);
  }
  .tree-item:hover { background: rgba(255,255,255,0.04); color: var(--text-normal); }
  .tree-item.active {
    background: rgba(139, 92, 246, 0.18);
    color: #fff;
    border-left: 3px solid var(--accent-purple);
  }
  .tree-title { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 185px; }
  .tree-path { font-size: 10.5px; color: var(--text-faint); font-family: ui-monospace, monospace; }

  .entity-chips-wrap { display: flex; flex-wrap: wrap; gap: 5px; }
  .entity-chip {
    background: rgba(34, 211, 238, 0.1);
    color: #67E8F9;
    border: 1px solid rgba(34, 211, 238, 0.25);
    border-radius: 999px;
    padding: 2px 9px;
    font-size: 11.5px;
    cursor: pointer;
  }
  .entity-chip.active {
    background: var(--accent-cyan);
    color: #090D16;
    font-weight: 700;
  }

  #sidebar-mutation-list { list-style: none; display: flex; flex-direction: column; gap: 6px; }
  .mutation-card {
    background: rgba(255,255,255,0.03);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    padding: 7px 8px;
    font-size: 11.5px;
  }
  .mut-summary { color: var(--text-normal); margin-bottom: 4px; line-height: 1.35; }
  .mut-meta { display: flex; justify-content: space-between; align-items: center; color: var(--text-faint); font-size: 10.5px; }
  .mut-undo-btn {
    background: rgba(244, 63, 94, 0.15); color: #FDA4AF;
    border: 1px solid rgba(244, 63, 94, 0.35);
    border-radius: 4px; padding: 1px 6px; font-size: 10.5px; cursor: pointer;
  }

  /* Column 2: Center CodeMirror 6 Live-Preview Markdown Pane */
  .obsidian-editor-pane {
    display: flex;
    flex-direction: column;
    border-right: 1px solid var(--border-subtle);
    background: var(--bg-primary);
    position: relative;
    overflow: hidden;
  }
  .pane-tab-bar {
    height: 36px;
    background: var(--bg-secondary);
    border-bottom: 1px solid var(--border-subtle);
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 12px;
    font-size: 12px;
  }
  .editor-tab {
    display: inline-flex; align-items: center; gap: 6px;
    background: var(--bg-primary);
    border-top: 2px solid var(--accent-purple);
    padding: 6px 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    color: #F8FAFC;
  }
  .tab-meta-group { display: flex; align-items: center; gap: 10px; font-size: 11.5px; color: var(--text-muted); }

  #cm6-editor-host {
    flex: 1;
    overflow: auto;
    font-size: 14px;
  }
  .cm-editor { height: 100%; background: var(--bg-primary) !important; color: var(--text-normal) !important; }
  .cm-scroller { font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, "PingFang SC", monospace !important; line-height: 1.7 !important; padding: 14px 8px; }
  .cm-gutters { background: var(--bg-primary) !important; border-right: 1px solid rgba(255,255,255,0.04) !important; color: #475569 !important; }
  .cm-activeLine { background: rgba(139, 92, 246, 0.08) !important; }
  .cm-cursor { border-left: 2px solid var(--accent-purple) !important; }

  /* Keystone CodeMirror 6 Live-Preview Inline Capsule Badges */
  .cm-ks-pill {
    display: inline-flex;
    align-items: center;
    padding: 1px 7px;
    margin: 0 2px;
    border-radius: 5px;
    font-size: 11.5px;
    font-weight: 600;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    cursor: pointer;
    vertical-align: baseline;
  }
  .cm-ks-node_type {
    background: rgba(139, 92, 246, 0.22);
    color: #C4B5FD;
    border: 1px solid rgba(139, 92, 246, 0.45);
  }
  .cm-ks-node_id {
    background: rgba(245, 158, 11, 0.18);
    color: #FCD34D;
    border: 1px solid rgba(245, 158, 11, 0.4);
  }
  .cm-ks-status_falsified {
    background: rgba(244, 63, 94, 0.22);
    color: #FDA4AF;
    border: 1px solid rgba(244, 63, 94, 0.55);
  }
  .cm-ks-status_stale {
    background: rgba(251, 191, 36, 0.2);
    color: #FDE047;
    border: 1px solid rgba(251, 191, 36, 0.5);
  }
  .cm-ks-date_tag {
    background: rgba(148, 163, 184, 0.14);
    color: #CBD5E1;
  }
  .cm-ks-entity_tag {
    background: rgba(34, 211, 238, 0.16);
    color: #67E8F9;
    border: 1px solid rgba(34, 211, 238, 0.35);
  }
  .cm-ks-edge_positive {
    background: rgba(16, 185, 129, 0.18);
    color: #6EE7B7;
    border: 1px solid rgba(16, 185, 129, 0.4);
  }
  .cm-ks-edge_negative {
    background: rgba(244, 63, 94, 0.22);
    color: #FB7185;
    border: 1px solid rgba(244, 63, 94, 0.5);
  }

  /* Cursor / Obsidian Copilot newly woven line breathing animation */
  @keyframes ksBreathingGlow {
    0% { background-color: rgba(16, 185, 129, 0.32); }
    50% { background-color: rgba(245, 158, 11, 0.22); }
    100% { background-color: rgba(16, 185, 129, 0.08); }
  }
  .cm-ks-ai-woven-line {
    animation: ksBreathingGlow 3.2s ease-in-out infinite;
    border-left: 3px solid #10B981 !important;
  }

  /* Inline Cmd+K Copilot Floating Palette inside Editor Pane */
  .inline-cmdk-overlay {
    position: absolute;
    top: 52px;
    left: 50%;
    transform: translateX(-50%);
    width: min(560px, 92%);
    background: #1E1E2E;
    border: 1px solid var(--accent-purple);
    box-shadow: 0 18px 48px rgba(0, 0, 0, 0.65);
    border-radius: 10px;
    padding: 12px 14px;
    z-index: 50;
    display: none;
    flex-direction: column;
    gap: 8px;
  }
  .inline-cmdk-overlay.open { display: flex; }
  .cmdk-header {
    display: flex; justify-content: space-between; align-items: center;
    font-size: 11.5px; color: #C4B5FD; font-weight: 600;
  }
  .cmdk-input-row { display: flex; gap: 8px; }
  .cmdk-input-row input {
    flex: 1; background: #11111B; color: #fff;
    border: 1px solid rgba(255,255,255,0.16);
    border-radius: 6px; padding: 8px 11px; font-size: 13px;
  }
  .cmdk-submit-btn {
    background: var(--accent-purple); color: #fff; border: none;
    border-radius: 6px; padding: 0 14px; font-weight: 600; cursor: pointer;
  }

  /* Column 3: Right Split Bi-Temporal Graph & Scrubber Pane */
  .obsidian-graph-pane {
    display: flex;
    flex-direction: column;
    background: #0B0E14;
    position: relative;
    overflow: hidden;
  }
  .graph-canvas-wrap { flex: 1; position: relative; width: 100%; height: 100%; }
  #bitemporal-graph-canvas { width: 100%; height: 100%; display: block; cursor: grab; }
  #bitemporal-graph-canvas:active { cursor: grabbing; }

  #wgpu-telemetry-bar {
    position: absolute; top: 10px; left: 12px;
    background: rgba(17, 17, 27, 0.86);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    padding: 5px 10px;
    display: flex; gap: 12px;
    font-size: 11.5px; color: var(--text-muted);
    pointer-events: none;
  }
  .restored-pill { color: #34D399; font-weight: 600; }

  .graph-help-hint {
    position: absolute; top: 10px; right: 12px;
    background: rgba(17, 17, 27, 0.78);
    border: 1px solid var(--border-subtle);
    border-radius: 6px;
    padding: 4px 9px;
    font-size: 11px; color: var(--text-faint);
    pointer-events: none;
  }

  .graph-scrubber-dock {
    height: 48px;
    background: var(--bg-secondary);
    border-top: 1px solid var(--border-subtle);
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 0 16px;
    font-size: 12px;
  }
  .graph-scrubber-dock input[type="range"] {
    flex: 1;
    accent-color: var(--accent-purple);
    cursor: pointer;
  }
  #time-scrubber-label {
    min-width: 110px;
    text-align: right;
    font-family: ui-monospace, monospace;
    color: var(--accent-gold);
    font-weight: 700;
  }
</style>
</head>
<body>
  <!-- Top Obsidian Workspace Header -->
  <header class="obsidian-topbar">
    <div class="topbar-left">
      <span class="brand-pill">🟣 Keystone Vault</span>
      <button class="ks-btn cmdk-trigger" id="open-cmdk-btn">✨ ⌘K 行内 AI 织入</button>
      <span id="save-status-badge" style="color:var(--text-faint);font-size:11.5px">✓ All changes synced to .md &amp; SQLite</span>
    </div>
    <div class="topbar-right">
      <span id="cursor-node-indicator" style="color:#C4B5FD;font-family:monospace;font-size:11.5px">Cursor ⇄ Graph Linked</span>
      <select class="ks-select" id="theme-select">
        <option value="tva_timeline">Theme: Obsidian Gold (TVA)</option>
        <option value="blueprint_cad">Theme: Blueprint CAD</option>
        <option value="outer_wilds_stars">Theme: Outer Wilds Stars</option>
      </select>
      <button class="ks-btn" id="top-undo-btn">↺ Undo Last Write</button>
    </div>
  </header>

  <!-- 3-Column Obsidian Split IDE -->
  <main class="obsidian-workspace">
    <!-- Far-Left Icon Ribbon -->
    <nav class="obsidian-ribbon">
      <div class="ribbon-icon active" title="Vault Files">📁</div>
      <div class="ribbon-icon" title="Bi-Temporal Split View">◫</div>
      <div class="ribbon-icon" title="Inline Cmd+K Weave" onclick="document.getElementById('open-cmdk-btn').click()">✨</div>
    </nav>

    <!-- Left Sidebar: Vault File Tree, @Entity Filter, & Undo History -->
    <aside class="obsidian-sidebar">
      <section>
        <div class="sidebar-section-header">
          <span>📁 Vault Files (.md)</span>
          <button class="ks-btn" id="new-case-btn" style="padding:1px 6px;font-size:11px">+ New</button>
        </div>
        <ul id="vault-file-list"></ul>
      </section>

      <section>
        <div class="sidebar-section-header"><span>👤 @Entity Threads</span></div>
        <div class="entity-chips-wrap" id="sidebar-entity-list"></div>
      </section>

      <section style="flex:1">
        <div class="sidebar-section-header"><span>🕒 Recent Writes &amp; Undo</span></div>
        <ul id="sidebar-mutation-list"></ul>
      </section>
    </aside>

    <!-- Center Pane: CodeMirror 6 Live-Preview Markdown Editor -->
    <section class="obsidian-editor-pane">
      <div class="pane-tab-bar">
        <div class="editor-tab">
          <span>📝</span>
          <span id="active-tab-filename">cases/2025-w-partnership.md</span>
        </div>
        <div class="tab-meta-group">
          <button class="ks-btn active" id="toggle-live-preview-btn">◉ Live Preview</button>
        </div>
      </div>

      <!-- Inline Cmd+K Copilot Floating Modal -->
      <div class="inline-cmdk-overlay" id="inline-cmdk-modal">
        <div class="cmdk-header">
          <span>✨ Keystone Inline AI Weave (自动归类 Fact / Note / Decision 并无损织入当前 .md)</span>
          <button class="ks-btn" id="close-cmdk-btn" style="padding:1px 6px">Esc</button>
        </div>
        <form class="cmdk-input-row" id="inline-cmdk-form">
          <input type="text" id="inline-cmdk-input" placeholder="输入自然语言（例如：2026-06-28 和 @老张 复盘后决定启动二期审计，由 #f-102 触发）..." />
          <button type="submit" class="cmdk-submit-btn">织入文档 ↵</button>
        </form>
      </div>

      <!-- CodeMirror 6 Mount Container -->
      <div id="cm6-editor-host"></div>
    </section>

    <!-- Right Split Pane: Bi-Temporal Timeline & Causal Graph (2D / 2.5D / 3D) -->
    <section class="obsidian-graph-pane">
      <div class="pane-tab-bar">
        <div style="font-weight:600;color:#CBD5E1">🌌 Bi-Temporal Timeline &amp; Causal Graph</div>
        <div style="display:flex;gap:6px">
          <button class="ks-btn" id="dim-btn-2d">2D Blueprint</button>
          <button class="ks-btn active" id="dim-btn-2.5d">2.5D Sandbox</button>
          <button class="ks-btn" id="dim-btn-3d">3D Corridor</button>
        </div>
      </div>

      <div class="graph-canvas-wrap">
        <canvas id="bitemporal-graph-canvas"></canvas>
        <div id="wgpu-telemetry-bar">Loading wgpu telemetry...</div>
        <div class="graph-help-hint">💡 点击任意节点卡片 ➔ 左侧编辑器自动跳转到对应 Markdown 行</div>
      </div>

      <div class="graph-scrubber-dock">
        <span>⏪ 认知时间回溯 (Time-Travel Scrubber):</span>
        <input type="range" id="time-scrubber-input" min="0" max="5" value="5" />
        <span id="time-scrubber-label">LIVE (Now)</span>
      </div>
    </section>
  </main>

  <script src="/workbench-bundle.js"></script>
</body>
</html>
"#;
