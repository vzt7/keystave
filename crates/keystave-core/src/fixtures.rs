//! Test-only sample vaults. Compiled for this crate's tests and for
//! crates that enable the `test-fixtures` feature from `[dev-dependencies]`; the shipped binaries
//! never contain it.

use std::fs;
use std::path::Path;

use crate::error::Result;
use crate::vault::Vault;

pub const W_PARTNERSHIP_CASE_ID: &str = "2025-w-partnership";
pub const W_MEETING_SOURCE_PATH: &str = "sources/2026-06-17-w-meeting.md";
pub const W_MEETING_SOURCE_FILENAME: &str = "2026-06-17-w-meeting.md";

pub const E5_RECALL_QUERY: &str = "Light rail service ends at eleven every night.";

/// Build the same seven-file ZIP as the release job without a Python or
/// network dependency in Rust tests.
pub fn e5_package(temp: &Path) -> std::path::PathBuf {
    let assets = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/organizer");
    let path = temp.join(format!("keystave-{}.zip", crate::embedding::MODEL));
    let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .compression_level(Some(6));
    for name in [
        "e5-small.ort",
        "normalizer.bin",
        "unigram.bin",
        "NOTICE",
        "LICENSE-MIT",
        "LICENSE-ORT",
        "ThirdPartyNotices.txt",
    ] {
        zip.start_file(name, options).unwrap();
        let mut src = fs::File::open(assets.join(name)).unwrap();
        std::io::copy(&mut src, &mut zip).unwrap();
    }
    zip.finish().unwrap();
    path
}

/// An English query has no lexical match in either Chinese note or node id.
/// Preload the real E5 assets so even release-mode test binaries stay offline.
pub fn init_with_e5_recall_sample(home: &Path, root: &Path) -> Result<Vault> {
    fs::create_dir_all(home)?;
    let model = home.join("models").join(crate::embedding::MODEL);
    let assets = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/organizer");
    fs::create_dir_all(&model)?;
    for name in ["e5-small.ort", "unigram.bin", "normalizer.bin"] {
        fs::copy(assets.join(name), model.join(name))?;
    }
    let mut vault = Vault::init_bare(root)?;
    fs::write(
        root.join(".keystave/cases/notes.md"),
        "---\ncase_id: notes\ntitle: 记录\n---\n\
         - [fact] #n-001 夜班护士抽签选出本周值日生。\n\
         - [fact] #n-002 轻轨每晚十一点后停止运行。\n",
    )?;
    fs::write(root.join("timetable.md"), "轻轨每晚十一点后停止运行。")?;
    vault.sync_all()?;
    Ok(vault)
}

/// Writes the sample case, source note and principles into the vault at `root`, replacing its
/// principles file. The next sync indexes them.
pub fn write_w_partnership_sample(root: &Path) -> Result<()> {
    let ks_dir = root.join(".keystave");
    fs::create_dir_all(ks_dir.join("cases"))?;
    fs::create_dir_all(ks_dir.join("principles"))?;
    fs::create_dir_all(root)?;
    fs::write(
        ks_dir.join("principles/core-principles.md"),
        SAMPLE_PRINCIPLES_MD,
    )?;
    fs::write(
        ks_dir.join(format!("cases/{W_PARTNERSHIP_CASE_ID}.md")),
        SAMPLE_CASE_W_PARTNERSHIP_MD,
    )?;
    fs::write(
        root.join(W_MEETING_SOURCE_FILENAME),
        SAMPLE_SOURCE_W_MEETING_MD,
    )?;
    Ok(())
}

/// A vault as `Vault::init` used to leave it: no tutorial case, plus the W partnership sample,
/// indexed.
pub fn init_with_w_partnership_sample(root: impl AsRef<Path>) -> Result<Vault> {
    let vault = Vault::init_bare(root.as_ref())?;
    let vault_root = vault.root().to_path_buf();
    drop(vault);
    write_w_partnership_sample(&vault_root)?;
    let mut vault = Vault::open(&vault_root)?;
    vault.sync_all()?;
    Ok(vault)
}

pub const SAMPLE_PRINCIPLES_MD: &str = r##"---
principles_set: "core-principles"
---

# 核心经验与决策原则库

## [principle] #prin-001 主权与书面协议先行
- tags: ["partnership", "equity", "contract", "prototype"]
- derived_from: ["2025-w-partnership"]
- content: 在未签署具备法律效力的书面合伙、权属或保密协议前，不提前交付核心代码、架构原型或商业核心资源。

## [principle] #prin-002 重大合作提议 48 小时冷却期
- tags: ["partnership", "equity", "decision"]
- derived_from: ["2025-w-partnership"]
- content: 收到外部口头期权、干股或重大利益提议时，至少留出 48 小时冷却期核实对方过往履约记录，不在当天做实质性投入承诺。
"##;

pub const SAMPLE_CASE_W_PARTNERSHIP_MD: &str = r##"---
case_id: "2025-w-partnership"
title: "W 合伙立项与止损复盘"
track: "Track-A-Venture"
tags: ["partnership", "equity", "contract"]
status: "closed"
summary: "口头承诺阶段先行投入精力，对方关键节点失约后及时拒绝10%占股提议并止损退出"
---

# W 合伙立项与止损复盘

## 2026-06 早期接洽与信号
- [fact] #f-101 @2026-06-17 @W女士 对方口头承诺共同出资并约定线上关键节点
- [idea] #n-301 @2026-06-20 @W女士 (folded, falsified @2026-06-26) 她平时沟通很热情，应该会按时推进
- [fact] #f-102 @2026-06-26 @W女士 关键节点失约，且事后 9 天内零主动解释或补偿动作
- [note] #i-201 @2026-06-26 @W女士 合作优先级极低，属于典型的低成本社交承诺
  - <- causes: #f-101, #f-102
  - ! falsifies: #n-301

## 2026-07 决策与经验沉淀
- [decision] #d-401 @2026-06-27 @W女士 拒绝 10% 占股提议，立即终止合作谈判止损
  - <- causes: #i-201
  - -> links: #prin-001, #prin-002
"##;

pub const SAMPLE_SOURCE_W_MEETING_MD: &str = r##"# 2026-06-17 W女士合作接洽原始随记与会议摘录

> 类型：自由随写 / 原始沟通记录（未提炼手稿）
> 关联卷宗：`cases/2025-w-partnership.md`

## 6月17日 晚间语音通话随记
- W女士在电话中非常热情，反复强调她手头有现成的行业渠道资源，提出双方共同出资成立新项目组。
- 口头约定 **6月26日 20:00** 进行第一次线上产品原型与出资比例对齐会，她承诺会提前发一份渠道清单。
- 当时的直观感受：她沟通反馈很快，看似推进意愿很强（事后复盘发现这只是低成本的社交寒暄）。

## 6月26日 失约与次日10%干股提议原话记录
- 6月26日当晚未上线，未提前请假；此后连续 9 天没有任何主动解释或交付动作。
- 6月27日对方突然发来消息：“最近太忙忘了，我看你原型做得差不多了，要不我直接拿 10% 干股帮你对接资源，协议后面再补？”
- 结论：直接触碰“未签书面协议不交付核心资产”红线，当场回绝并终止合作。
"##;
