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
            "✅ Keystone Workbench initialized on {:?}: {}",
            vault_path, summary
        );
        return Ok(());
    }

    let addr = format!("127.0.0.1:{port}");
    let listener = TcpListener::bind(&addr)?;
    println!("╔══════════════════════════════════════════════════════════════════════════╗");
    println!("║ 🌌 Keystone 2D/2.5D/3D Bi-Temporal Workbench Live Server                 ║");
    println!("╠══════════════════════════════════════════════════════════════════════════╣");
    println!("║ • Workbench URL : http://{addr:<46} ║");
    println!(
        "║ • Active Vault  : {:<54} ║",
        vault_path.display().to_string()
    );
    println!("║ • GPU Engine    : Pure Rust wgpu (120fps Single-Pass Rigid Synthesis)    ║");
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
    let mut buf = [0u8; 65536];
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
    } else {
        let html = INTERACTIVE_WORKBENCH_HTML;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\n\r\n{}",
            html.len(),
            html
        );
        stream.write_all(resp.as_bytes())?;
    }
    Ok(())
}

const INTERACTIVE_WORKBENCH_HTML: &str = r#"<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Keystone — Bi-Temporal Case Vault & 120fps wgpu Workbench</title>
<style>
  :root {
    --bg: #07090E;
    --panel: rgba(15, 20, 32, 0.88);
    --border: rgba(245, 166, 35, 0.35);
    --gold: #F5A623;
    --crimson: #FF3B30;
    --purple: #A855F7;
    --cyan: #22D3EE;
    --text: #F1F5F9;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", monospace; }
  body { background: var(--bg); color: var(--text); height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
  header { background: var(--panel); border-bottom: 1px solid var(--border); padding: 10px 18px; display: flex; justify-content: space-between; align-items: center; gap: 12px; z-index: 10; }
  .btn-group button, select, input[type="text"] {
    background: #131B2E; color: var(--text); border: 1px solid rgba(255,255,255,0.2);
    padding: 5px 10px; border-radius: 6px; cursor: pointer; font-size: 13px;
  }
  .btn-group button.active { background: var(--gold); color: #07090E; font-weight: 700; border-color: var(--gold); }
  main { flex: 1; display: grid; grid-template-columns: 1fr 340px; position: relative; overflow: hidden; }
  #viewport-wrap { position: relative; width: 100%; height: 100%; }
  canvas { width: 100%; height: 100%; display: block; cursor: grab; }
  .telemetry-pill {
    position: absolute; top: 14px; left: 16px; background: var(--panel);
    border: 1px solid var(--border); padding: 6px 12px; border-radius: 8px; font-size: 12px; color: #94A3B8;
  }
  .bottom-dock {
    position: absolute; bottom: 18px; left: 50%; transform: translateX(-50%);
    width: min(760px, 92%); background: var(--panel); border: 1px solid var(--border);
    border-radius: 12px; padding: 12px 16px; display: flex; flex-direction: column; gap: 10px;
    backdrop-filter: blur(12px);
  }
  .scrubber-row { display: flex; align-items: center; gap: 10px; font-size: 13px; }
  .scrubber-row input[type="range"] { flex: 1; accent-color: var(--gold); }
  .cmdk-row { display: flex; gap: 8px; }
  .cmdk-row input { flex: 1; padding: 8px 12px; }
  aside {
    background: var(--panel); border-left: 1px solid var(--border); padding: 16px;
    overflow-y: auto; display: flex; flex-direction: column; gap: 14px; font-size: 13px;
  }
  .node-item { padding: 8px; border-radius: 6px; background: rgba(255,255,255,0.04); margin-bottom: 6px; border-left: 3px solid var(--gold); }
  .node-item.falsified { border-left-color: var(--crimson); opacity: 0.65; }
  .node-item.stale { border-left-color: #FBBF24; }
  .node-item.whatif { border-left-color: var(--purple); }
</style>
</head>
<body>
<header>
  <div><strong>KEYSTONE 拱顶石</strong> · <span id="vault-info">Bi-Temporal Case Vault</span></div>
  <div class="btn-group">
    🎥
    <button id="btn-2d" onclick="setDim('2d')">[1] 2D Blueprint</button>
    <button id="btn-2.5d" class="active" onclick="setDim('2.5d')">[2] 2.5D Sandbox</button>
    <button id="btn-3d" onclick="setDim('3d')">[3] 3D Corridor</button>
  </div>
  <div class="btn-group">
    👤 <select id="entity-select" onchange="setEntity(this.value)"><option value="">All @Entity</option></select>
    🎨 <select id="theme-select" onchange="setTheme(this.value)">
      <option value="tva_timeline">TVA Sacred Timeline</option>
      <option value="blueprint_cad">Architectural Blueprint</option>
      <option value="outer_wilds_stars">Outer Wilds Stars</option>
    </select>
    <button onclick="ipc('undo_last_mutation', {})">↺ Undo Last Write</button>
  </div>
</header>
<main>
  <div id="viewport-wrap">
    <canvas id="stage"></canvas>
    <div class="telemetry-pill" id="telemetry">Loading wgpu telemetry...</div>
    <div class="bottom-dock">
      <div class="scrubber-row">
        <span>⏪ Time-Travel Scrubber:</span>
        <input type="range" id="scrubber" min="0" max="4" value="4" oninput="onScrub(this.value)" />
        <strong id="scrubber-label" style="color:var(--gold)">LIVE (Now)</strong>
      </div>
      <form class="cmdk-row" onsubmit="submitCmdK(event)">
        <input type="text" id="cmdk-input" placeholder="⌘K 输入自然语言直接落盘 .md（如：2026-06-28 和 @老张 决定启动二期审计）..." />
        <button type="submit" style="background:var(--gold);color:#000;font-weight:700;padding:0 14px;border-radius:6px;border:none;cursor:pointer">归档上链</button>
      </form>
    </div>
  </div>
  <aside>
    <h3>📖 CASE &amp; BI-TEMPORAL NODES</h3>
    <div id="node-list"></div>
  </aside>
</main>
<script>
const SCRUB_DATES = ["2026-06-17", "2026-06-18", "2026-06-20", "2026-06-26", null];
let SNAP = null;
let yaw = 0.0, zoom = 1.0;

async function ipc(command, payload) {
  const res = await fetch('/api/ipc', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({ command, payload })
  });
  SNAP = await res.json();
  syncHud();
}

function setDim(dimension) { ipc('set_viewport_dimension', { dimension }); }
function setEntity(entity_name) { ipc('highlight_entity_thread', { entity_name: entity_name || null }); }
function setTheme(theme_id) { ipc('set_visual_theme', { theme_id }); }
function onScrub(idx) {
  const ts = SCRUB_DATES[Number(idx)];
  document.getElementById('scrubber-label').textContent = ts || 'LIVE (Now)';
  ipc('set_scrubber_timestamp', { timestamp: ts });
}
function submitCmdK(e) {
  e.preventDefault();
  const input = document.getElementById('cmdk-input');
  if (!input.value.trim()) return;
  ipc('submit_cmd_k_dump', { raw_text: input.value.trim() });
  input.value = '';
}

window.addEventListener('keydown', (e) => {
  if (document.activeElement.tagName === 'INPUT') return;
  if (e.key === '1') setDim('2d');
  if (e.key === '2') setDim('2.5d');
  if (e.key === '3') setDim('3d');
});

function syncHud() {
  if (!SNAP) return;
  ['2d', '2.5d', '3d'].forEach(d => {
    document.getElementById('btn-' + d).className = (SNAP.active_dimension === d) ? 'active' : '';
  });
  const f = SNAP.latest_frame;
  document.getElementById('telemetry').innerHTML =
    `🌌 <strong>wgpu 120fps Pass</strong> · ${(f.frame_time_micros/1000).toFixed(2)}ms/frame · ` +
    `${f.node_count} nodes · ${f.edge_count} edges · Drift: ${f.max_anchor_drift_error.toFixed(4)} · ` +
    `Visible@T: ${f.active_visible_nodes_at_scrubber} (Restored: ${f.restored_falsified_nodes_at_scrubber})`;

  const sel = document.getElementById('entity-select');
  if (sel.options.length <= 1 && SNAP.entity_names) {
    SNAP.entity_names.forEach(name => {
      const opt = document.createElement('option');
      opt.value = name; opt.textContent = '@' + name;
      sel.appendChild(opt);
    });
  }

  const list = document.getElementById('node-list');
  const scrub = SNAP.scrubber_timestamp;
  list.innerHTML = (SNAP.scene?.nodes || []).map(n => {
    const isWhatIf = n.branch_id !== 'main';
    let effectiveStatus = n.status;
    if (scrub && n.recorded_at > scrub) return '';
    if (scrub && n.invalidated_at && n.invalidated_at > scrub) effectiveStatus = 'active (restored @ ' + scrub + ')';
    const cls = isWhatIf ? 'whatif' : (effectiveStatus.startsWith('falsified') ? 'falsified' : (effectiveStatus === 'stale' ? 'stale' : ''));
    return `<div class="node-item ${cls}">
      <div><strong>${n.node_id}</strong> [${n.node_type}] <small>${n.event_time || n.recorded_at}</small></div>
      <div>Branch: ${n.branch_id} · Status: <strong>${effectiveStatus}</strong></div>
    </div>`;
  }).join('');
}

function projectPoint(node, dim, w, h) {
  const p = dim === '2d' ? node.pos_2d : (dim === '3d' ? node.pos_3d : node.pos_2_5d);
  const isoX = (p.x - 25) * 14 * zoom;
  const isoY = (dim === '2d') ? (p.y * 12) : (p.y * 10 - p.z * 8);
  return [w * 0.35 + isoX, h * 0.48 + isoY];
}

function renderLoop() {
  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d');
  if (canvas.width !== canvas.clientWidth || canvas.height !== canvas.clientHeight) {
    canvas.width = canvas.clientWidth; canvas.height = canvas.clientHeight;
  }
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = SNAP?.active_theme_id === 'blueprint_cad' ? '#0B2545' : (SNAP?.active_theme_id === 'outer_wilds_stars' ? '#090D16' : '#07090E');
  ctx.fillRect(0, 0, w, h);

  if (SNAP && SNAP.scene) {
    const dim = SNAP.active_dimension;
    const scrub = SNAP.scrubber_timestamp;
    const posMap = {};
    SNAP.scene.nodes.forEach(n => { posMap[n.node_id] = projectPoint(n, dim, w, h); });

    // Draw edges
    SNAP.scene.edges.forEach(e => {
      const a = posMap[e.source_id], b = posMap[e.target_id];
      if (!a || !b) return;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.bezierCurveTo((a[0]+b[0])*0.5, a[1]-18, (a[0]+b[0])*0.5, b[1]-18, b[0], b[1]);
      ctx.strokeStyle = e.polarity === '-' ? '#FF3B30' : (e.branch_id !== 'main' ? '#A855F7' : '#F5A623');
      ctx.lineWidth = e.polarity === '-' ? 2.5 : 2.0;
      ctx.setLineDash(e.polarity === '-' ? [6, 4] : []);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    // Draw nodes
    SNAP.scene.nodes.forEach(n => {
      if (scrub && n.recorded_at > scrub) return;
      let status = n.status;
      if (scrub && n.invalidated_at && n.invalidated_at > scrub) status = 'active';
      const [x, y] = posMap[n.node_id];
      ctx.fillStyle = '#111827';
      ctx.strokeStyle = status === 'falsified' ? '#FF3B30' : (status === 'stale' ? '#FBBF24' : (n.branch_id !== 'main' ? '#A855F7' : '#F5A623'));
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(x - 54, y - 22, 108, 44, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#F8FAFC';
      ctx.font = 'bold 12px monospace';
      ctx.fillText(n.node_id + ' [' + n.node_type + ']', x - 46, y - 4);
      ctx.fillStyle = '#94A3B8';
      ctx.font = '11px monospace';
      ctx.fillText(status, x - 46, y + 14);
    });
  }
  requestAnimationFrame(renderLoop);
}

ipc('snapshot_state', {});
setInterval(() => ipc('snapshot_state', {}), 1500);
requestAnimationFrame(renderLoop);
</script>
</body>
</html>
"#;
