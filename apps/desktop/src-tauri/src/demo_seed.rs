//! Rich demo / QA corpus seeding for the workbench.
//!
//! `ensure_rich_demo_vault` in `main.rs` seeds three hand-written projects. This module adds a much
//! larger, still realistic corpus so the workbench can be exercised against many projects, cases,
//! sources and principles:
//!
//! - `proj-atlas-growth` (`decision_os`) — B2B SaaS pricing, channels, funnel, churn
//! - `proj-supply-chain` (`decision_os`) — hardware supply resilience, audits, compliance
//! - `proj-mobile-platform` (`adr_architect`) — mobile ADRs, crash budget, release train
//! - `proj-orion-lore` (`narrative_engine`) — second-world lore, foreshadowing, payoffs
//! - `proj-stress-mesh` (`decision_os`) — generated 120+ node / 120+ edge graph for layout & FPS tests
//!
//! Seeding is idempotent: a project is skipped as soon as `<project>/.keystone` exists, so existing
//! vaults only receive the projects they do not have yet. Sources and principles are written as
//! canonical Markdown (see `docs/architecture/storage-and-schema.md`) and indexed through
//! `Vault::sync_all`, so `ks rebuild` reproduces the same graph deterministically.

use std::fs;
use std::path::Path;

use anyhow::Result;
use keystone_core::{
    BranchWhatIfRequest, CaseMetaPatch, InvalidateRequest, UpsertCaseRequest, UpsertNodeInput,
    Vault,
};

// ─────────────────────────────────────────────────────────────────────────────
// Compact spec builders (keeps the corpus below readable and diff-friendly)
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Clone, Default)]
struct SeedNode {
    id: String,
    node_type: String,
    event_time: String,
    entities: Vec<String>,
    content: String,
    recorded_at: Option<String>,
    invalidated_at: Option<String>,
    folded: bool,
    causes: Vec<String>,
    supports: Vec<String>,
    depends_on: Vec<String>,
    links: Vec<String>,
    falsifies: Vec<String>,
    supersedes: Vec<String>,
    sources: Vec<String>,
}

fn node(kind: &str, id: &str, time: &str, entities: &[&str], content: &str) -> SeedNode {
    SeedNode {
        id: id.to_string(),
        node_type: kind.to_string(),
        event_time: time.to_string(),
        entities: entities.iter().map(|e| e.to_string()).collect(),
        content: content.to_string(),
        ..SeedNode::default()
    }
}

fn fact(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("fact", id, t, e, c)
}
fn note(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("note", id, t, e, c)
}
fn idea(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("idea", id, t, e, c)
}
fn decision(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("decision", id, t, e, c)
}
fn outcome(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("outcome", id, t, e, c)
}
fn metric(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("metric", id, t, e, c)
}
fn incident(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("incident", id, t, e, c)
}
fn hypothesis(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("hypothesis", id, t, e, c)
}
fn workaround(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("workaround", id, t, e, c)
}
fn guideline(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("guideline", id, t, e, c)
}
fn canon(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("canon", id, t, e, c)
}
fn foreshadow(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("foreshadow", id, t, e, c)
}
fn scene(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("scene", id, t, e, c)
}
fn world_lore(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("world_lore", id, t, e, c)
}

fn refs(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|i| i.to_string()).collect()
}

impl SeedNode {
    fn folded(mut self) -> Self {
        self.folded = true;
        self
    }
    fn recorded(mut self, date: &str) -> Self {
        self.recorded_at = Some(date.to_string());
        self
    }
    fn falsified(mut self, date: &str) -> Self {
        self.invalidated_at = Some(date.to_string());
        self
    }
    fn causes(mut self, ids: &[&str]) -> Self {
        self.causes = refs(ids);
        self
    }
    fn supports(mut self, ids: &[&str]) -> Self {
        self.supports = refs(ids);
        self
    }
    fn depends_on(mut self, ids: &[&str]) -> Self {
        self.depends_on = refs(ids);
        self
    }
    fn links(mut self, ids: &[&str]) -> Self {
        self.links = refs(ids);
        self
    }
    fn falsifies(mut self, ids: &[&str]) -> Self {
        self.falsifies = refs(ids);
        self
    }
    fn supersedes(mut self, ids: &[&str]) -> Self {
        self.supersedes = refs(ids);
        self
    }
    fn cite(mut self, citation: &str) -> Self {
        self.sources.push(citation.to_string());
        self
    }

    fn into_input(self) -> UpsertNodeInput {
        let recorded = self.recorded_at.unwrap_or_else(|| self.event_time.clone());
        UpsertNodeInput {
            id: self.id,
            node_type: self.node_type,
            event_time: Some(self.event_time),
            entities: self.entities,
            is_folded: Some(self.folded),
            recorded_at: Some(recorded),
            invalidated_at: self.invalidated_at,
            content: self.content,
            causes: self.causes,
            supports: self.supports,
            depends_on: self.depends_on,
            links: self.links,
            falsifies: self.falsifies,
            supersedes: self.supersedes,
            sources: self.sources,
        }
    }
}

struct SeedCase {
    id: &'static str,
    title: &'static str,
    track: &'static str,
    tags: &'static [&'static str],
    status: &'static str,
    summary: &'static str,
    section: &'static str,
    nodes: Vec<SeedNode>,
}

struct SeedSource {
    path: &'static str,
    body: &'static str,
}

struct SeedPrinciple {
    id: &'static str,
    title: &'static str,
    tags: &'static [&'static str],
    derived_from: &'static [&'static str],
    content: &'static str,
}

/// Post-upsert bi-temporal mutation: falsify `node` in `case` at `date` (cascades `stale` downstream).
struct SeedInvalidation {
    case_id: &'static str,
    node_id: &'static str,
    date: &'static str,
}

/// Counterfactual sandbox branch for the "what-if" UI.
struct SeedBranch {
    branch_id: &'static str,
    case_id: &'static str,
    pivot_node_id: &'static str,
    title: &'static str,
    hypothesis: &'static str,
}

struct SeedProject {
    id: &'static str,
    name: &'static str,
    mode: &'static str,
    description: &'static str,
    sources: Vec<SeedSource>,
    principles: Vec<SeedPrinciple>,
    cases: Vec<SeedCase>,
    invalidations: Vec<SeedInvalidation>,
    branch: Option<SeedBranch>,
}

// ─────────────────────────────────────────────────────────────────────────────
// Writer
// ─────────────────────────────────────────────────────────────────────────────

/// Seeds every corpus project that is not present yet; returns the ids that were created.
pub fn seed_extra_demo_projects(primary_root: &Path) -> Result<Vec<String>> {
    let specs = vec![
        atlas_growth_project(),
        supply_chain_project(),
        mobile_platform_project(),
        orion_lore_project(),
        stress_mesh_project(),
    ];

    let mut created = Vec::new();
    for spec in specs {
        let project_root = primary_root
            .join(".keystone")
            .join("projects")
            .join(spec.id);
        if project_root.join(".keystone").exists() {
            continue;
        }
        fs::create_dir_all(&project_root)?;
        seed_project(&project_root, &spec)?;
        created.push(spec.id.to_string());
    }
    Ok(created)
}

fn seed_project(root: &Path, spec: &SeedProject) -> Result<()> {
    let mut vault = Vault::init(root)?;
    keystone_renderer::write_project_meta_json(
        root,
        spec.id,
        spec.name,
        spec.mode,
        spec.description,
    )?;

    // Tier 1: free-form sources (indexed for `@source` citations and FTS recall).
    let sources_dir = root.join("sources");
    fs::create_dir_all(&sources_dir)?;
    for source in &spec.sources {
        let file_name = source.path.trim_start_matches("sources/");
        fs::write(sources_dir.join(file_name), source.body)?;
    }

    // Tier 2: structured cases on the `main` branch.
    for case in &spec.cases {
        vault.upsert(
            &UpsertCaseRequest {
                case_id: case.id.to_string(),
                case_meta: Some(CaseMetaPatch {
                    title: Some(case.title.to_string()),
                    mode: Some(spec.mode.to_string()),
                    track: Some(case.track.to_string()),
                    tags: Some(case.tags.iter().map(|t| t.to_string()).collect()),
                    status: Some(case.status.to_string()),
                    summary: Some(case.summary.to_string()),
                }),
                branch_id: "main".to_string(),
                section_heading: Some(case.section.to_string()),
                nodes: case.nodes.iter().cloned().map(|n| n.into_input()).collect(),
            },
            "demo-seed-corpus",
        )?;
    }

    // Tier 3: cross-case principles.
    write_principles(root, spec)?;

    // Bi-temporal showcase: real invalidation path (falsified + cascaded `stale`).
    for inv in &spec.invalidations {
        vault.invalidate(
            &InvalidateRequest {
                case_id: inv.case_id.to_string(),
                branch_id: "main".to_string(),
                target_node_id: inv.node_id.to_string(),
                falsified_by_node_id: None,
                invalidated_at: Some(inv.date.to_string()),
            },
            "demo-seed-corpus",
        )?;
    }

    // Counterfactual branch (SQLite-only sandbox).
    if let Some(branch) = &spec.branch {
        vault.branch_what_if(&BranchWhatIfRequest {
            branch_id: branch.branch_id.to_string(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: branch.pivot_node_id.to_string(),
            case_id: branch.case_id.to_string(),
            title: branch.title.to_string(),
            hypothesis: branch.hypothesis.to_string(),
            nodes: vec![decision(
                "wi-dec-001",
                "2026-09-01",
                &["Demo"],
                "反事实决策：按假设分支执行并记录后续影响",
            )
            .causes(&[branch.pivot_node_id])
            .into_input()],
        })?;
    }

    // Index sources + principles into the derived SQLite graph.
    vault.sync_all()?;
    Ok(())
}

fn write_principles(root: &Path, spec: &SeedProject) -> Result<()> {
    if spec.principles.is_empty() {
        return Ok(());
    }
    let mut body = format!(
        "---\nprinciples_set: \"core-principles\"\nmode: \"{}\"\n---\n\n# 核心经验与决策原则库\n",
        spec.mode
    );
    for principle in &spec.principles {
        let tags = principle
            .tags
            .iter()
            .map(|t| format!("\"{t}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let derived = principle
            .derived_from
            .iter()
            .map(|d| format!("\"{d}\""))
            .collect::<Vec<_>>()
            .join(", ");
        body.push_str(&format!(
            "\n## [principle] #{} {}\n- tags: [{}]\n- derived_from: [{}]\n- content: {}\n",
            principle.id, principle.title, tags, derived, principle.content
        ));
    }
    fs::write(root.join("principles").join("core-principles.md"), body)?;
    Ok(())
}

// ─────────────────────────────────────────────────────────────────────────────
// Project 1 — B2B SaaS growth, pricing & churn (`decision_os`)
// ─────────────────────────────────────────────────────────────────────────────

fn atlas_growth_project() -> SeedProject {
    SeedProject {
        id: "proj-atlas-growth",
        name: "Atlas 增长与定价复盘",
        mode: "decision_os",
        description: "B2B SaaS 定价重构、渠道审计、新手引导漏斗、企业试点与流失挽回的完整决策链",
        sources: vec![
            SeedSource {
                path: "sources/2026-01-14-pricing-interviews.md",
                body: r##"# 2026-01-14 客户价格敏感度访谈原始记录

> 类型：自由随写 / 访谈底稿（未提炼手稿）
> 关联卷宗：`cases/2026-q1-pricing-reset.md`

## 1. 访谈名单与背景（1月14日 10:00-18:30）
- 受访：@恒远集团 采购总监、@禾木云 平台负责人、@星桥科技 技术合伙人、@周航 内部销售负责人等 10 位。
- 统一提问口径：若客单价上调 15%，哪些功能是"必须保留"、哪些可以降级或按需增购？

## 2. 关键原话摘录
- @恒远集团："我们真正在意的是审计留痕和单点登录，报表导出漂亮不漂亮不影响续约决策。"
- @星桥科技："如果三年期预付能锁价，我们愿意把预算提前到本季度，但需要财务上能按年确认。"
- @禾木云："按席位计费对我们不合适，我们坐席波动很大，希望按活跃项目数计费。"

## 3. 一条典型的长句原话（用于测试编辑器横向滚动与行号列遮挡）
- @恒远集团 采购总监原话：我们内部审批流程要求所有对外付款必须匹配到具体交付里程碑，因此任何无法拆分到里程碑的年度预付方案在财务侧都会被退回重提，这不是价格问题而是流程合规问题，请在报价单里把交付节点、验收标准、付款比例、违约条款与数据主权归属全部写清楚，否则我们只能选择按季度小额采购。

## 4. 观察与推断（待提炼）
- 价格弹性在"合规与安全"类功能上接近刚性，在"报表与看板"类功能上弹性明显。
- 三年期预付的障碍不在金额，而在财务确认方式与里程碑拆分。
"##,
            },
            SeedSource {
                path: "sources/2026-04-08-channel-audit-export.md",
                body: r##"# 2026-04-08 渠道投放数据导出与抽样核查说明

> 类型：自由随写 / 数据导出说明
> 关联卷宗：`cases/2026-q2-channel-audit.md`

## 1. 导出范围
- 时间窗口：2026-01-01 ~ 2026-03-31，来源为三家代理商（A/B/C）与自建渠道。
- 字段：线索数、有效接通、到访、签单、单条线索成本（元）、异常标记。

## 2. 汇总（3 月）
- 代理商 A：线索 1,240，成本 610 元/条，签单 9
- 代理商 B：线索 880，成本 585 元/条，签单 4
- 代理商 C：线索 1,510，成本 640 元/条，签单 6
- 自建渠道：线索 420，成本 340 元/条，签单 8

## 3. 抽样核查方法
- 随机抽取 200 条线索做电话回访，接通 126 条（63%）。
- 判定"刷量"的口径：同一设备指纹 24 小时内提交 ≥ 5 条、或联系方式为空号/停机。
- 结果：命中口径的仅 11 条（5.5%），未达到"系统性刷量"的证据门槛。

## 4. 待验证方向
- 投放词包与落地页主题偏移：抽样中 68 条明确表示"点进来发现不是我要的功能"。
"##,
            },
            SeedSource {
                path: "sources/2026-07-14-onboarding-interviews.md",
                body: r##"# 2026-07-14 新手引导漏斗访谈纪要

> 类型：自由随写 / 用户研究纪要
> 关联卷宗：`cases/2026-q3-onboarding-funnel.md`

## 1. 访谈设置
- 对象：注册 7 天内未创建首个项目的 10 位新用户，每人 25 分钟。
- 目标：定位"注册 → 创建项目"环节的放弃原因。

## 2. 原始结论
- 8/10 位卡在"不知道要导入什么格式"，其中 5 位尝试上传 CSV 失败后离开。
- 4/10 位担心上传内部数据会泄露，希望有"先空着看看"的路径。
- 2/10 位完全没意识到需要"创建项目"这一步，以为注册后即进入工作台。

## 3. 可执行线索
- 提供样例模板（CSV / Markdown）并允许一键生成演示数据。
- 空白项目路径需要在首屏可见，而不是藏在二级菜单。
"##,
            },
        ],
        principles: vec![
            SeedPrinciple {
                id: "prin-101",
                title: "不以降价应对降价",
                tags: &["pricing", "retention", "strategy"],
                derived_from: &["2026-q1-pricing-reset"],
                content: "竞品降价时优先调整结构（分层、账期、预付折扣），只有价格弹性测算证明新增客户可覆盖折让损失时才做全量降价。",
            },
            SeedPrinciple {
                id: "prin-102",
                title: "沉默即流失信号",
                tags: &["churn", "customer-success"],
                derived_from: &["2026-q2-churn-postmortem"],
                content: "续约前 60 天无登录的客户应按高风险处理，把客户成功资源前置到沉默期而非到期提醒期。",
            },
            SeedPrinciple {
                id: "prin-103",
                title: "试点期先交付合规硬门槛",
                tags: &["enterprise", "compliance"],
                derived_from: &["2026-q4-enterprise-pilot"],
                content: "企业试点的成败取决于 SSO、审计留痕与数据主权条款等合规硬门槛，功能丰富度排在其次。",
            },
        ],
        cases: vec![
            SeedCase {
                id: "2026-q1-pricing-reset",
                title: "2026 Q1 定价重构：从全量降价到分层账期",
                track: "Growth",
                tags: &["pricing", "packaging", "prepay"],
                status: "active",
                summary: "竞品降价后放弃全量跟进，改为功能分层 + 三年期预付折扣，预付占比与 ARR 双升。",
                section: "定价决策与验证",
                nodes: vec![
                    fact(
                        "f-101",
                        "2026-01-12",
                        &["林悦", "周航"],
                        "竞品 A 宣布全线下调 18%，同期我方续费率降至 71%",
                    )
                    .cite("sources/2026-01-14-pricing-interviews.md#L3-L9 \"价格访谈背景\""),
                    idea(
                        "i-201",
                        "2026-01-15",
                        &["林悦"],
                        "假说：直接跟进全量降价可在两个季度内挽回流失客户",
                    )
                    .folded()
                    .causes(&["#f-101"]),
                    note(
                        "n-301",
                        "2026-01-20",
                        &["周航"],
                        "价格弹性测算：客单价下调 12% 需新增 40% 客户才能打平毛利",
                    )
                    .causes(&["#f-101"])
                    .falsifies(&["#i-201"]),
                    idea(
                        "i-202",
                        "2026-01-16",
                        &["周航"],
                        "假说：把合规与审计能力下放到低配套餐可提升中标率",
                    )
                    .folded()
                    .falsified("2026-01-22"),
                    decision(
                        "d-401",
                        "2026-01-28",
                        &["林悦", "周航"],
                        "决策：不做全量降价，改为三年期预付折扣 + 功能分层（合规能力留在标准版）",
                    )
                    .causes(&["#n-301"])
                    .links(&["#prin-101"]),
                    outcome(
                        "o-501",
                        "2026-04-10",
                        &["林悦"],
                        "结果：预付合同占比 34%，ARR 环比 +9%，续费率回升至 78%",
                    )
                    .causes(&["#d-401"]),
                    fact(
                        "f-102",
                        "2026-02-02",
                        &["陈工"],
                        "功能分层上线后 6 家大客户因权限模型差异集中提工单",
                    )
                    .causes(&["#d-401"]),
                    note(
                        "n-302",
                        "2026-02-08",
                        &["陈工"],
                        "推演：迁移摩擦集中在自定义角色与继承权限的映射缺失",
                    )
                    .depends_on(&["#f-102"]),
                    decision(
                        "d-402",
                        "2026-02-15",
                        &["陈工", "周航"],
                        "决策：提供一键权限映射脚本并保留 90 天双轨权限",
                    )
                    .causes(&["#n-302"])
                    .supports(&["#o-501"]),
                ],
            },
            SeedCase {
                id: "2026-q2-channel-audit",
                title: "2026 Q2 渠道审计：刷量假说被证伪",
                track: "Growth",
                tags: &["channel", "audit", "attribution"],
                status: "active",
                summary: "线索成本翻倍，刷量假说被抽样核查证伪，真实归因是词包与落地页错配。",
                section: "渠道核查与切换",
                nodes: vec![
                    fact(
                        "f-111",
                        "2026-04-02",
                        &["苏晴"],
                        "三家代理商单条线索成本由 280 元升至 610 元",
                    )
                    .cite("sources/2026-04-08-channel-audit-export.md#L9-L14 \"三月渠道汇总\""),
                    idea(
                        "i-211",
                        "2026-04-05",
                        &["苏晴"],
                        "假说：代理商使用机器刷量抬高了有效线索口径",
                    )
                    .folded()
                    .causes(&["#f-111"]),
                    fact(
                        "f-112",
                        "2026-04-08",
                        &["苏晴"],
                        "抽样 200 条线索，接通率 63%，命中刷量口径仅 5.5%，证据不足",
                    )
                    .falsifies(&["#i-211"])
                    .cite("sources/2026-04-08-channel-audit-export.md#L16-L20 \"抽样核查口径\""),
                    note(
                        "n-311",
                        "2026-04-12",
                        &["苏晴"],
                        "归因：投放词包与落地页主题偏移，68/200 明确表示功能不符预期",
                    )
                    .causes(&["#f-112"]),
                    note(
                        "n-312",
                        "2026-04-13",
                        &["苏晴"],
                        "对策草案：按词包分组重建落地页并做 A/B 对照",
                    )
                    .causes(&["#i-211"]),
                    decision(
                        "d-411",
                        "2026-04-18",
                        &["苏晴", "林悦"],
                        "决策：暂停 2 家代理商，自建投放团队试跑并按词包重建落地页",
                    )
                    .causes(&["#n-311"]),
                    outcome(
                        "o-511",
                        "2026-07-01",
                        &["苏晴"],
                        "结果：自建渠道线索成本回落至 340 元，签单 8 家",
                    )
                    .causes(&["#d-411"]),
                ],
            },
            SeedCase {
                id: "2026-q3-onboarding-funnel",
                title: "2026 Q3 新手引导漏斗：导入步骤是断点",
                track: "Product",
                tags: &["onboarding", "funnel", "ux"],
                status: "active",
                summary: "隐私顾虑被证伪，真实断点是格式不清；模板 + 空白项目路径把转化抬到 31%。",
                section: "漏斗诊断与改造",
                nodes: vec![
                    fact(
                        "f-121",
                        "2026-07-05",
                        &["周航"],
                        "注册到创建首个项目的转化率 23%，低于 35% 目标",
                    ),
                    note(
                        "n-321",
                        "2026-07-09",
                        &["周航"],
                        "漏斗断点定位在\"导入数据\"步骤，该步放弃率 47%",
                    )
                    .causes(&["#f-121"]),
                    idea(
                        "i-221",
                        "2026-07-11",
                        &["周航"],
                        "假说：用户不愿上传内部数据，隐私顾虑是主要阻力",
                    )
                    .folded()
                    .causes(&["#n-321"]),
                    fact(
                        "f-122",
                        "2026-07-14",
                        &["周航"],
                        "10 场访谈中 8 场卡在\"不知道要导入什么格式\"，仅 4 场提到隐私",
                    )
                    .falsifies(&["#i-221"])
                    .cite("sources/2026-07-14-onboarding-interviews.md#L8-L12 \"访谈原始结论\""),
                    decision(
                        "d-421",
                        "2026-07-20",
                        &["周航", "林悦"],
                        "决策：内置 3 个样例模板，并把\"跳过导入的空白项目\"放到首屏",
                    )
                    .causes(&["#f-122"]),
                    outcome(
                        "o-521",
                        "2026-08-20",
                        &["周航"],
                        "结果：创建项目转化率 23% → 31%，导入步骤放弃率降至 26%",
                    )
                    .causes(&["#d-421"]),
                ],
            },
            SeedCase {
                id: "2026-q4-enterprise-pilot",
                title: "2026 Q4 企业试点：合规硬门槛优先",
                track: "Enterprise",
                tags: &["enterprise", "sso", "audit"],
                status: "active",
                summary: "以 SSO 与审计导出换取试点通过，240 席位年度框架续签。",
                section: "试点推进与转正",
                nodes: vec![
                    fact(
                        "f-131",
                        "2026-08-03",
                        &["林悦", "恒远集团"],
                        "与恒远集团签署 3 个月试点协议，覆盖 120 席位",
                    ),
                    note(
                        "n-331",
                        "2026-08-10",
                        &["林悦"],
                        "推演：SAML SSO 与操作审计导出是采购审批的硬门槛",
                    )
                    .causes(&["#f-131"])
                    .links(&["#prin-103"]),
                    decision(
                        "d-431",
                        "2026-08-18",
                        &["陈工", "林悦"],
                        "决策：本季度优先交付 SAML SSO 与审计日志导出，其他需求顺延",
                    )
                    .causes(&["#n-331"]),
                    fact(
                        "f-132",
                        "2026-09-02",
                        &["陈工", "恒远集团"],
                        "试点期日活 78%，安全团队每日导出审计日志用于合规留痕",
                    )
                    .causes(&["#d-431"]),
                    decision(
                        "d-432",
                        "2026-10-06",
                        &["林悦"],
                        "决策：按 240 席位续签并进入年度框架采购",
                    )
                    .causes(&["#f-132"]),
                ],
            },
            SeedCase {
                id: "2026-q2-churn-postmortem",
                title: "2026 Q2 流失复盘：沉默期预警",
                track: "Customer-Success",
                tags: &["churn", "postmortem", "health-score"],
                status: "active",
                summary: "9 家到期未续客户中 7 家在流失前 60 天无登录，据此建立沉默预警流程。",
                section: "流失归因与流程",
                nodes: vec![
                    fact(
                        "f-141",
                        "2026-06-30",
                        &["苏晴"],
                        "二季度流失 14 家客户，其中 9 家到期未续约",
                    ),
                    note(
                        "n-341",
                        "2026-07-02",
                        &["苏晴"],
                        "归因：9 家中 7 家在流失前 60 天无任何登录行为",
                    )
                    .causes(&["#f-141"]),
                    decision(
                        "d-441",
                        "2026-07-08",
                        &["苏晴", "周航"],
                        "决策：建立 30 天沉默预警，客户成功在沉默第 7 天介入",
                    )
                    .causes(&["#n-341"])
                    .links(&["#prin-102"]),
                    outcome(
                        "o-541",
                        "2026-09-30",
                        &["苏晴"],
                        "结果：三季度沉默客户挽回率 38%，到期未续降至 4 家",
                    )
                    .causes(&["#d-441"]),
                ],
            },
            SeedCase {
                id: "2026-q3-partner-integration",
                title: "2026 Q3 生态集成：只读 API 与集成市场",
                track: "Platform",
                tags: &["integration", "api", "ecosystem"],
                status: "active",
                summary: "与禾木云完成双向同步后开放只读 API，集成渠道贡献 11% 新签。",
                section: "集成开放与收益",
                nodes: vec![
                    fact(
                        "f-151",
                        "2026-07-22",
                        &["陈工", "禾木云"],
                        "与禾木云完成 API 对接，双向同步 12 万条记录无丢失",
                    ),
                    note(
                        "n-351",
                        "2026-08-01",
                        &["陈工"],
                        "推演：集成商渠道可带来约 15% 新增线索，但需限制写入权限",
                    )
                    .causes(&["#f-151"]),
                    decision(
                        "d-451",
                        "2026-08-12",
                        &["林悦", "陈工"],
                        "决策：开放只读 API 并上线集成市场页，写入能力另行评审",
                    )
                    .causes(&["#n-351"])
                    .supersedes(&["#d-441"]),
                    outcome(
                        "o-551",
                        "2026-10-15",
                        &["林悦"],
                        "结果：集成渠道贡献 11% 新签，未出现越权写入工单",
                    )
                    .causes(&["#d-451"]),
                ],
            },
        ],
        invalidations: vec![SeedInvalidation {
            case_id: "2026-q2-channel-audit",
            node_id: "i-211",
            date: "2026-04-08",
        }],
        branch: Some(SeedBranch {
            branch_id: "what-if/full-price-cut",
            case_id: "2026-q1-pricing-reset",
            pivot_node_id: "d-401",
            title: "反事实：2026-01 直接全量降价 18%",
            hypothesis: "若当期跟进竞品全量降价 18%，续费率与 ARR 会怎样演化",
        }),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Project 2 — Hardware supply resilience (`decision_os`)
// ─────────────────────────────────────────────────────────────────────────────

fn supply_chain_project() -> SeedProject {
    SeedProject {
        id: "proj-supply-chain",
        name: "硬件供应链韧性与合规",
        mode: "decision_os",
        description: "双供应商切换、长交期囤货、代工厂质量事故、跨境物流改道与关税合规的决策链",
        sources: vec![
            SeedSource {
                path: "sources/2026-02-11-factory-audit.md",
                body: r##"# 2026-02-11 代工厂审厂与产能核查记录

> 类型：自由随写 / 现场审厂底稿
> 关联卷宗：`cases/2026-q2-factory-quality.md`, `cases/2026-q1-dual-sourcing.md`

## 1. 审厂范围
- 对象：华南两家 SMT 代工厂（甲厂 / 乙厂），核查贴片良率、老化测试与追溯体系。
- 方法：随机抽取 3 个批次各 200 片做全检，并要求提供过去 6 个月的出货检验报告。

## 2. 核查结果
- 甲厂：抽检不良率 0.8%，但追溯记录手工填写，批次无法反查到具体贴片机台。
- 乙厂：抽检不良率 1.4%，MES 可追溯到机台、温曲线与操作员，异常批次能 4 小时内圈定范围。
- 两家均表示旺季（9-11 月）产能排期需提前 8 周锁定。

## 3. 风险提示
- 甲厂良率更优但追溯缺失，一旦发生批量事故无法快速界定影响范围。
- 乙厂良率略差但追溯完整，返工成本可测算。
"##,
            },
            SeedSource {
                path: "sources/2026-06-05-logistics-quotes.md",
                body: r##"# 2026-06-05 跨境物流报价与舱位对比

> 类型：自由随写 / 采购比价底稿
> 关联卷宗：`cases/2026-q3-logistics-reroute.md`

## 1. 三条路径对比（40HQ 单柜，USD）
- 路径 A（直航海运）：报价 4,200，门到门 34 天，旺季甩柜风险高。
- 路径 B（海运 + 中欧班列）：报价 6,800，门到门 26 天，需在口岸换装一次。
- 路径 C（空运包板）：报价 21,500，门到门 7 天，仅适合急件与样品。

## 2. 关键约束
- 客户合同约定交付延迟超过 10 天需按日赔付 0.3%。
- 霍尔木兹与红海航线保险费率较去年同期上浮 42%。

## 3. 需要进一步确认
- 路径 B 在口岸换装时的丢件责任划分与保险覆盖范围。
"##,
            },
            SeedSource {
                path: "sources/2026-08-19-tariff-checklist.md",
                body: r##"# 2026-08-19 关税与原产地合规清单

> 类型：自由随写 / 合规检查表
> 关联卷宗：`cases/2026-q3-tariff-compliance.md`

## 1. 需要留存的单据
- 原产地证书（Form A / CO）、提单、装箱单、发票、付汇凭证。
- BOM 中关键器件的采购发票，用于证明实质性改变（税则归类改变）。

## 2. 已发现的问题
- 两款型号的 PCBA 由第三国代工，按现行规则可能不满足实质性改变要求。
- 报关行建议补做"加工工序说明"并附工厂工时记录。

## 3. 结论
- 在补齐工序说明前，暂不主张优惠税率，按最惠国税率申报以避免后续追征。
"##,
            },
        ],
        principles: vec![
            SeedPrinciple {
                id: "prin-201",
                title: "双源不等分，先看追溯能力",
                tags: &["supply", "sourcing", "quality"],
                derived_from: &["2026-q1-dual-sourcing"],
                content: "第二供应商的产能可以小，但追溯与异常圈定能力必须达标；良率差异可以用工艺投入弥补，追溯缺失无法事后补救。",
            },
            SeedPrinciple {
                id: "prin-202",
                title: "囤货决策必须绑定可取消条款",
                tags: &["inventory", "cashflow"],
                derived_from: &["2026-q2-chip-stockpile"],
                content: "长交期物料的囤货量要与可取消/可改期的合同条款一同评估，否则只是把交付风险换成了现金流风险。",
            },
            SeedPrinciple {
                id: "prin-203",
                title: "合规不确定时按最严口径申报",
                tags: &["compliance", "customs"],
                derived_from: &["2026-q3-tariff-compliance"],
                content: "原产地与税则存疑时先按最严口径申报并留存工序证据，追征与滞纳金的代价远高于多缴的税款。",
            },
        ],
        cases: vec![
            SeedCase {
                id: "2026-q1-dual-sourcing",
                title: "2026 Q1 双供应商切换：追溯优先于良率",
                track: "Sourcing",
                tags: &["dual-source", "smt", "traceability"],
                status: "active",
                summary: "否决良率更优但追溯缺失的甲厂为主供，选择乙厂主供 + 甲厂备份。",
                section: "供应商切换决策",
                nodes: vec![
                    fact(
                        "f-201",
                        "2026-02-11",
                        &["赵工", "乙厂"],
                        "审厂抽检：甲厂不良率 0.8% 但追溯靠手工，乙厂 1.4% 可追溯到机台",
                    )
                    .cite("sources/2026-02-11-factory-audit.md#L8-L13 \"审厂核查结果\""),
                    note(
                        "n-301",
                        "2026-02-14",
                        &["赵工"],
                        "推演：批量事故的损失 = 不良率 × 无法圈定的在途与库存量",
                    )
                    .causes(&["#f-201"]),
                    decision(
                        "d-401",
                        "2026-02-20",
                        &["赵工", "采购总监"],
                        "决策：乙厂为主供（70%），甲厂为备份并要求半年内上线 MES 追溯",
                    )
                    .causes(&["#n-301"])
                    .links(&["#prin-201"]),
                    outcome(
                        "o-501",
                        "2026-06-15",
                        &["赵工"],
                        "结果：二季度一次批量事故在 4 小时内圈定 1,800 片范围，仅召回 6% 库存",
                    )
                    .causes(&["#d-401"]),
                ],
            },
            SeedCase {
                id: "2026-q2-chip-stockpile",
                title: "2026 Q2 芯片长交期囤货：假说被证伪",
                track: "Inventory",
                tags: &["chip", "lead-time", "inventory"],
                status: "active",
                summary: "囤货 6 个月用量的假说被需求测算证伪，改为 3 个月 + 可改期条款。",
                section: "库存与现金流权衡",
                nodes: vec![
                    fact(
                        "f-211",
                        "2026-04-06",
                        &["李敏"],
                        "主控芯片交期由 12 周拉长至 34 周，供应商要求预付 30%",
                    ),
                    idea(
                        "i-211",
                        "2026-04-08",
                        &["李敏"],
                        "假说：一次性囤积 6 个月用量可完全规避断料",
                    )
                    .folded()
                    .causes(&["#f-211"]),
                    note(
                        "n-311",
                        "2026-04-15",
                        &["李敏", "财务"],
                        "测算：6 个月囤货占用现金 2,400 万，若需求下修 20% 将形成 780 万呆滞",
                    )
                    .causes(&["#i-211"]),
                    decision(
                        "d-411",
                        "2026-04-22",
                        &["李敏", "财务"],
                        "决策：囤 3 个月用量 + 与供应商签可改期条款，剩余缺口用替代料验证兜底",
                    )
                    .causes(&["#n-311"])
                    .falsifies(&["#i-211"])
                    .links(&["#prin-202"]),
                    workaround(
                        "w-701",
                        "2026-05-06",
                        &["研发"],
                        "临时方案：为替代料做兼容固件分支，验证周期压缩到 3 周",
                    )
                    .supports(&["#d-411"]),
                    outcome(
                        "o-511",
                        "2026-08-30",
                        &["李敏"],
                        "结果：三季度需求下修 14%，因可改期条款仅形成 120 万呆滞",
                    )
                    .causes(&["#d-411"]),
                ],
            },
            SeedCase {
                id: "2026-q2-factory-quality",
                title: "2026 Q2 代工厂质量事故与范围圈定",
                track: "Quality",
                tags: &["quality", "recall", "mes"],
                status: "active",
                summary: "焊膏批次异常导致虚焊，靠追溯 4 小时圈定范围，未扩散到成品仓。",
                section: "事故处置与追溯",
                nodes: vec![
                    incident(
                        "inc-601",
                        "2026-05-18",
                        &["乙厂", "赵工"],
                        "老化测试不良率由 1.4% 突升至 4.2%，疑似焊膏批次异常",
                    ),
                    hypothesis(
                        "h-311",
                        "2026-05-18",
                        &["赵工"],
                        "假设：来料焊膏金属含量不达标导致虚焊",
                    )
                    .causes(&["#inc-601"]),
                    fact(
                        "f-212",
                        "2026-05-19",
                        &["乙厂", "赵工"],
                        "焊膏第三方检测合格；异常集中在 3 号贴片机台温区偏移",
                    )
                    .falsifies(&["#h-311"]),
                    decision(
                        "d-412",
                        "2026-05-20",
                        &["赵工", "乙厂"],
                        "决策：停用 3 号机台并回溯 8 天内全部批次，成品仓暂缓放行",
                    )
                    .causes(&["#f-212"]),
                    outcome(
                        "o-512",
                        "2026-05-26",
                        &["赵工"],
                        "结果：圈定 1,800 片返工，召回成本 14 万，未流出到客户",
                    )
                    .causes(&["#d-412"])
                    .links(&["#prin-201"]),
                ],
            },
            SeedCase {
                id: "2026-q3-logistics-reroute",
                title: "2026 Q3 跨境物流改道：班列替代直航",
                track: "Logistics",
                tags: &["logistics", "risk", "sla"],
                status: "active",
                summary: "直航甩柜风险叠加战争险上浮，改走海铁联运把门到门压到 26 天。",
                section: "路径比选与切换",
                nodes: vec![
                    fact(
                        "f-221",
                        "2026-06-05",
                        &["周工"],
                        "直航海运单柜 4,200 美元、34 天，雨季甩柜风险高；海铁联运 6,800 美元、26 天",
                    )
                    .cite("sources/2026-06-05-logistics-quotes.md#L3-L7 \"三条路径对比\""),
                    note(
                        "n-321",
                        "2026-06-09",
                        &["周工", "法务"],
                        "推演：客户合同延迟赔付 0.3%/天，提前 8 天可覆盖 2,600 美元差价",
                    )
                    .causes(&["#f-221"]),
                    decision(
                        "d-421",
                        "2026-06-15",
                        &["周工"],
                        "决策：主力批次改走海铁联运，空运仅保留急件，补购换装段一切险",
                    )
                    .causes(&["#n-321"])
                    .depends_on(&["#f-221"]),
                    outcome(
                        "o-521",
                        "2026-09-10",
                        &["周工"],
                        "结果：三季度准交率 96%，赔付支出同比下降 82%",
                    )
                    .causes(&["#d-421"]),
                ],
            },
            SeedCase {
                id: "2026-q3-tariff-compliance",
                title: "2026 Q3 关税与原产地合规",
                track: "Compliance",
                tags: &["tariff", "origin", "customs"],
                status: "active",
                summary: "第三国代工不满足实质性改变，按最惠国税率申报并补齐工序证据。",
                section: "税则归集与证据",
                nodes: vec![
                    fact(
                        "f-231",
                        "2026-08-19",
                        &["法务", "报关行"],
                        "两款型号 PCBA 由第三国代工，可能不满足实质性改变要求",
                    )
                    .cite("sources/2026-08-19-tariff-checklist.md#L8-L11 \"已发现的问题\""),
                    note(
                        "n-331",
                        "2026-08-22",
                        &["法务"],
                        "推演：一旦被追征，滞纳金与信用降级成本约为多缴税款的 3 倍",
                    )
                    .causes(&["#f-231"]),
                    decision(
                        "d-431",
                        "2026-08-28",
                        &["法务", "财务"],
                        "决策：暂不主张优惠税率，按最惠国税率申报并补做加工工序说明",
                    )
                    .causes(&["#n-331"])
                    .links(&["#prin-203"]),
                    guideline(
                        "g-801",
                        "2026-09-05",
                        &["法务"],
                        "规范：新机型立项时同步产出原产地证据包，缺件不得排产",
                    )
                    .causes(&["#d-431"]),
                ],
            },
        ],
        invalidations: vec![SeedInvalidation {
            case_id: "2026-q2-factory-quality",
            node_id: "h-311",
            date: "2026-05-19",
        }],
        branch: Some(SeedBranch {
            branch_id: "what-if/stockpile-6m",
            case_id: "2026-q2-chip-stockpile",
            pivot_node_id: "d-411",
            title: "反事实：一次性囤积 6 个月芯片",
            hypothesis: "若当时按 6 个月用量囤货，断料风险与现金流会如何变化",
        }),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Project 3 — Mobile platform ADRs (`adr_architect`)
// ─────────────────────────────────────────────────────────────────────────────

fn mobile_platform_project() -> SeedProject {
    SeedProject {
        id: "proj-mobile-platform",
        name: "移动端架构演进 (ADR)",
        mode: "adr_architect",
        description: "状态管理选型、离线同步冲突、崩溃率预算、包体瘦身与灰度发布列车的架构决议",
        sources: vec![
            SeedSource {
                path: "sources/2026-03-02-crash-cluster-export.md",
                body: r##"# 2026-03-02 崩溃聚类导出说明

> 类型：自由随写 / 监控导出说明
> 关联卷宗：`cases/adr-103-crash-budget.md`

## 1. 导出窗口
- 2026-02-20 ~ 2026-03-01，灰度版本 8.12.0-rc1，覆盖 12 万日活。

## 2. 崩溃 Top 5（按影响用户数）
- `NullPointerException @ SyncWorker.applyPatch` — 影响 4,180 用户，崩溃率 1.42%
- `ANR @ SqliteWalCheckpoint` — 影响 1,320 用户
- `IllegalStateException @ FragmentManager.commit` — 影响 860 用户
- `OOM @ ImagePipeline.decode` — 影响 540 用户
- `Timeout @ GrpcChannel.awaitReady` — 影响 210 用户

## 3. 结论
- 崩溃集中在离线同步后的补丁应用阶段，且与"弱网 + 后台唤醒"强相关。
- 8.12 的 0.3% 崩溃率预算已被击穿，需要回滚或热修。
"##,
            },
            SeedSource {
                path: "sources/2026-05-21-package-analysis.md",
                body: r##"# 2026-05-21 包体分析脚本输出

> 类型：自由随写 / 构建产物分析
> 关联卷宗：`cases/adr-104-package-slimming.md`

## 1. 现状
- Android AAB 下载体积 48.6 MB（目标 ≤ 32 MB）。
- 资源 19.4 MB、DEX 14.2 MB、native 11.8 MB、其他 3.2 MB。

## 2. 主要占用
- 未压缩的矢量底图与多倍图冗余：6.8 MB
- 三套统计 SDK 功能重叠：4.1 MB
- 未开启 R8 full mode + 资源混淆：DEX 可压缩约 3.2 MB

## 3. 风险
- 关闭多倍图需验证低端机显示效果；统计 SDK 合并涉及埋点口径对齐。
"##,
            },
        ],
        principles: vec![
            SeedPrinciple {
                id: "prin-301",
                title: "离线优先以可回放日志为准",
                tags: &["offline", "sync", "architecture"],
                derived_from: &["adr-102-offline-sync"],
                content: "离线优先的同步必须保留可回放的变更日志，冲突解决策略随日志重放，而不是随界面状态比对。",
            },
            SeedPrinciple {
                id: "prin-302",
                title: "崩溃预算击穿即回滚",
                tags: &["release", "quality", "slo"],
                derived_from: &["adr-103-crash-budget"],
                content: "灰度期间崩溃率超过预算 1.5 倍即自动回滚，禁止以\"影响面小\"为由继续放量。",
            },
            SeedPrinciple {
                id: "prin-303",
                title: "包体预算纳入立项门槛",
                tags: &["size", "build"],
                derived_from: &["adr-104-package-slimming"],
                content: "每个版本立项时先声明包体增量预算，超预算的资源与 SDK 需在提测前替换或裁剪。",
            },
        ],
        cases: vec![
            SeedCase {
                id: "adr-101-state-management",
                title: "ADR-101：状态管理方案选型",
                track: "Client-Arch",
                tags: &["state", "unidirectional", "migration"],
                status: "active",
                summary: "以单向数据流 + 可回放事件替代双向绑定，迁移期双轨并行 2 个版本。",
                section: "选型与迁移路径",
                nodes: vec![
                    metric(
                        "m-601",
                        "2026-01-08",
                        &["客户端组"],
                        "线上问题中 38% 与状态错乱相关，平均定位耗时 6.2 小时",
                    ),
                    hypothesis(
                        "h-301",
                        "2026-01-10",
                        &["架构组"],
                        "假设：双向绑定导致状态来源不可枚举，是定位慢的主因",
                    )
                    .causes(&["#m-601"]),
                    workaround(
                        "w-701",
                        "2026-01-16",
                        &["架构组"],
                        "临时方案：为关键页面补装状态快照上报，先量化来源冲突比例",
                    )
                    .causes(&["#h-301"]),
                    decision(
                        "d-401",
                        "2026-01-24",
                        &["架构组", "客户端组"],
                        "决策：采用单向数据流 + 可回放事件总线，迁移期双轨并行两个版本",
                    )
                    .causes(&["#h-301"])
                    .links(&["#prin-301"]),
                    outcome(
                        "o-501",
                        "2026-04-30",
                        &["客户端组"],
                        "结果：状态类线上问题占比 38% → 14%，平均定位耗时降至 2.1 小时",
                    )
                    .causes(&["#d-401"]),
                ],
            },
            SeedCase {
                id: "adr-102-offline-sync",
                title: "ADR-102：离线同步与冲突解决",
                track: "Sync",
                tags: &["offline", "crdt", "conflict"],
                status: "active",
                summary: "放弃界面态比对，改为变更日志重放 + 字段级合并，弱网下冲突提示率降 63%。",
                section: "同步协议决议",
                nodes: vec![
                    incident(
                        "inc-602",
                        "2026-02-03",
                        &["同步组"],
                        "弱网环境下 1.8% 会话出现\"我的修改被覆盖\"投诉",
                    ),
                    hypothesis(
                        "h-302",
                        "2026-02-04",
                        &["同步组"],
                        "假设：按界面状态整体覆盖是冲突根因",
                    )
                    .causes(&["#inc-602"]),
                    note(
                        "n-302",
                        "2026-02-10",
                        &["同步组"],
                        "验证：以变更日志重放 + 字段级合并后，冲突提示率下降 63%",
                    )
                    .causes(&["#h-302"]),
                    decision(
                        "d-402",
                        "2026-02-14",
                        &["同步组", "架构组"],
                        "决策：离线优先以可回放变更日志为准，界面态不再作为同步真值",
                    )
                    .causes(&["#n-302"])
                    .links(&["#prin-301"]),
                    guideline(
                        "g-801",
                        "2026-02-20",
                        &["同步组"],
                        "规范：新增实体必须提供字段级合并函数与冲突可读提示",
                    )
                    .causes(&["#d-402"]),
                ],
            },
            SeedCase {
                id: "adr-103-crash-budget",
                title: "ADR-103：灰度崩溃预算与自动回滚",
                track: "Release-Quality",
                tags: &["crash", "rollout", "slo"],
                status: "active",
                summary: "8.12 灰度崩溃率击穿预算，回滚 + 修复 SyncWorker 补丁应用后重新放量。",
                section: "灰度放量与回滚",
                nodes: vec![
                    metric(
                        "m-602",
                        "2026-03-02",
                        &["Release", "客户端组"],
                        "8.12.0-rc1 崩溃率 1.42%，超出 0.3% 预算 4.7 倍",
                    )
                    .cite("sources/2026-03-02-crash-cluster-export.md#L9-L15 \"崩溃 Top 5\""),
                    hypothesis(
                        "h-303",
                        "2026-03-02",
                        &["同步组"],
                        "假设：崩溃集中在弱网后台唤醒时的补丁应用阶段",
                    )
                    .causes(&["#m-602"]),
                    workaround(
                        "w-702",
                        "2026-03-03",
                        &["Release"],
                        "临时方案：关闭后台唤醒同步开关并回滚灰度到 5%",
                    )
                    .causes(&["#h-303"]),
                    decision(
                        "d-403",
                        "2026-03-05",
                        &["Release", "同步组"],
                        "决策：全量回滚 8.12，修复补丁应用的空指针与超时后重新灰度",
                    )
                    .causes(&["#h-303"])
                    .links(&["#prin-302"]),
                    guideline(
                        "g-802",
                        "2026-03-08",
                        &["Release"],
                        "规范：崩溃率超预算 1.5 倍自动回滚，不接受\"影响面小\"的例外申请",
                    )
                    .causes(&["#d-403"]),
                    outcome(
                        "o-502",
                        "2026-04-02",
                        &["Release"],
                        "结果：8.12.1 灰度崩溃率 0.21%，全量后稳定在 0.18%",
                    )
                    .causes(&["#d-403"]),
                ],
            },
            SeedCase {
                id: "adr-104-package-slimming",
                title: "ADR-104：包体瘦身与预算门槛",
                track: "Build-Performance",
                tags: &["size", "r8", "resources"],
                status: "active",
                summary: "R8 full mode + 资源混淆 + 多倍图裁剪把下载体积压到 31.4 MB。",
                section: "瘦身实施与验收",
                nodes: vec![
                    metric(
                        "m-603",
                        "2026-05-21",
                        &["构建组"],
                        "Android 下载体积 48.6 MB，超出 32 MB 目标 52%",
                    )
                    .cite("sources/2026-05-21-package-analysis.md#L3-L6 \"包体现状\""),
                    note(
                        "n-303",
                        "2026-05-24",
                        &["构建组"],
                        "分析：矢量与多倍图冗余 6.8 MB、统计 SDK 重叠 4.1 MB、DEX 可压 3.2 MB",
                    )
                    .causes(&["#m-603"]),
                    decision(
                        "d-404",
                        "2026-05-30",
                        &["构建组", "客户端组"],
                        "决策：开 R8 full mode + 资源混淆，裁多倍图并合并统计 SDK",
                    )
                    .causes(&["#n-303"])
                    .supersedes(&["#d-401"])
                    .links(&["#prin-303"]),
                    outcome(
                        "o-503",
                        "2026-07-18",
                        &["构建组"],
                        "结果：下载体积 31.4 MB，低端机首屏渲染时间下降 220ms",
                    )
                    .causes(&["#d-404"]),
                ],
            },
            SeedCase {
                id: "adr-105-release-train",
                title: "ADR-105：双周发布列车与冻结窗口",
                track: "Release-Process",
                tags: &["release-train", "freeze", "process"],
                status: "active",
                summary: "固定双周列车 + 72 小时冻结窗口，紧急修复走独立热修通道。",
                section: "发布节奏治理",
                nodes: vec![
                    incident(
                        "inc-603",
                        "2026-06-11",
                        &["Release"],
                        "一月内三次紧急发版，两次因合并窗口混乱导致回归用例漏跑",
                    ),
                    note(
                        "n-304",
                        "2026-06-14",
                        &["Release"],
                        "推演：无序合并使回归集不稳定，漏跑概率与合并次数正相关",
                    )
                    .causes(&["#inc-603"]),
                    decision(
                        "d-405",
                        "2026-06-20",
                        &["Release", "QA"],
                        "决策：固定双周发布列车，发版前 72 小时冻结合并，仅热修通道例外",
                    )
                    .causes(&["#n-304"]),
                    guideline(
                        "g-803",
                        "2026-06-25",
                        &["Release", "QA"],
                        "规范：热修必须附最小回归清单与责任人，24 小时内补验收报告",
                    )
                    .supports(&["#d-405"]),
                    outcome(
                        "o-504",
                        "2026-09-01",
                        &["QA"],
                        "结果：紧急发版由月均 3 次降至 0.6 次，回归漏跑归零",
                    )
                    .causes(&["#d-405"]),
                ],
            },
        ],
        invalidations: vec![SeedInvalidation {
            case_id: "adr-102-offline-sync",
            node_id: "h-302",
            date: "2026-02-10",
        }],
        branch: Some(SeedBranch {
            branch_id: "what-if/keep-dual-binding",
            case_id: "adr-101-state-management",
            pivot_node_id: "d-401",
            title: "反事实：保留双向绑定继续演进",
            hypothesis: "若不迁移到单向数据流，状态类问题与定位耗时将如何演化",
        }),
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Project 4 — Second-world narrative bible (`narrative_engine`)
// ─────────────────────────────────────────────────────────────────────────────

fn orion_lore_project() -> SeedProject {
    SeedProject {
        id: "proj-orion-lore",
        name: "《猎户座残响》叙事设定集",
        mode: "narrative_engine",
        description: "盐漠列车、潮汐记忆与穹顶围城三线交织的设定、伏笔埋设与回收台账",
        sources: vec![
            SeedSource {
                path: "sources/2026-04-18-outline-scratch.md",
                body: r##"# 2026-04-18 大纲随写与灵感碎片

> 类型：自由随写 / 大纲草稿
> 关联卷宗：`cases/ch01-orion-drift.md`, `cases/ch02-salt-desert.md`

## 1. 想保留的意象
- 盐漠上行驶的列车，车厢是移动的记忆档案馆，每位乘客必须上交一段记忆作为车票。
- 潮汐把海底城市的旧日回响推上岸，听见的人会短暂说出一门死语言。
- 穹顶城邦靠抽签决定谁去维护外层护盾，抽签结果被记录在"回声簿"上。

## 2. 待定的规则
- 记忆上交后是否可赎回？初稿设定为"只有一次赎回机会，且必须用他人记忆交换"。
- 死语言的听者是否会永久失去母语能力？暂定只持续 36 小时。

## 3. 与主线的关系
- 女主 @苏弥 的家族负责看守回声簿，她在第一章就已知道抽签被篡改。
"##,
            },
            SeedSource {
                path: "sources/2026-06-30-continuity-qa.md",
                body: r##"# 2026-06-30 设定答疑与连续性核对

> 类型：自由随写 / 世界观问答
> 关联卷宗：`cases/lore-timeline.md`, `cases/ch03-tide-memory.md`

## 1. 纪年
- 大裂隙纪元第 41 年，航标灯熄灭后进入"残响纪"。
- 列车时刻表以残响纪元年为基准，每 12 站增设一次"静默站"用于更换记录介质。

## 2. 需要核对的三处矛盾
- 第三章说潮汐记忆能保存 40 年，但第一章的档案馆记录显示上限为 27 年。
- 穹顶护盾的抽签频率在两份草稿里分别是"每月一次"和"每季一次"。
- 盐漠列车的燃料来源前后不一致：地热 vs 拾获的旧纪元电池。

## 3. 结论
- 统一为：潮汐记忆上限 27 年；抽签每季一次；列车使用旧纪元电池，地热仅在静默站补给。
"##,
            },
        ],
        principles: vec![
            SeedPrinciple {
                id: "prin-401",
                title: "伏笔必须在三章内回收或标记待回收",
                tags: &["foreshadow", "pacing"],
                derived_from: &["ch01-orion-drift", "ch03-tide-memory"],
                content: "每条埋设的伏笔都要指定回收章节或明确标注\"长期线索\"，避免读者与作者同时遗忘。",
            },
            SeedPrinciple {
                id: "prin-402",
                title: "设定冲突以最早成文的一版为准",
                tags: &["continuity", "worldbuilding"],
                derived_from: &["lore-timeline"],
                content: "连续性冲突以最早成文的设定为准，后续调整必须显式 supersede 旧条目并同步更新相关章节。",
            },
        ],
        cases: vec![
            SeedCase {
                id: "ch01-orion-drift",
                title: "第一章：盐漠上的记忆列车",
                track: "Main-Line",
                tags: &["opening", "train", "memory"],
                status: "active",
                summary: "苏弥登车并识破车票规则，暗示回声簿曾被人为改写。",
                section: "登车与规则揭示",
                nodes: vec![
                    canon(
                        "c-801",
                        "2026-04-20",
                        &["苏弥", "盐漠列车"],
                        "残响纪元年起，所有跨漠列车实行\"记忆车票\"制度",
                    ),
                    scene(
                        "s-901",
                        "2026-04-22",
                        &["苏弥", "检票员"],
                        "苏弥用一段被涂改过的童年记忆换取车票，检票员迟疑但放行",
                    )
                    .causes(&["#c-801"]),
                    foreshadow(
                        "fo-701",
                        "2026-04-25",
                        &["苏弥"],
                        "伏笔：苏弥知道抽签被篡改，但未说明信息来源（拟第四章回收）",
                    )
                    .links(&["#prin-401"])
                    .causes(&["#s-901"]),
                    world_lore(
                        "l-801",
                        "2026-04-26",
                        &["档案馆"],
                        "记忆档案馆以 27 年为介质上限，超期记忆会自发重叠",
                    )
                    .depends_on(&["#c-801"]),
                ],
            },
            SeedCase {
                id: "ch02-salt-desert",
                title: "第二章：静默站的第七次换轨",
                track: "Main-Line",
                tags: &["silent-station", "battery", "sabotage"],
                status: "active",
                summary: "静默站补给暴露电池来源，列车被故意导向废弃支线。",
                section: "补给与脱轨危机",
                nodes: vec![
                    scene(
                        "s-902",
                        "2026-05-06",
                        &["苏弥", "机械师老吴"],
                        "静默站补给时老吴发现电池组被人为并联了废弃旧纪元电池",
                    ),
                    draft(
                        "dr-701",
                        "2026-05-08",
                        &["苏弥"],
                        "草稿：支线尽头埋着一座被风沙掩埋的档案馆入口",
                    )
                    .folded()
                    .causes(&["#s-902"]),
                    canon(
                        "c-802",
                        "2026-05-10",
                        &["机械师老吴"],
                        "列车燃料为旧纪元电池，地热仅在静默站用于补给与更换介质",
                    )
                    .causes(&["#s-902"]),
                    foreshadow(
                        "fo-702",
                        "2026-05-12",
                        &["苏弥", "机械师老吴"],
                        "伏笔：蓄意并联者熟悉列车电路，指向随车人员（拟第五章回收）",
                    )
                    .causes(&["#s-902"])
                    .links(&["#prin-401"]),
                ],
            },
            SeedCase {
                id: "ch03-tide-memory",
                title: "第三章：潮汐把死语言推上岸",
                track: "Tide-Line",
                tags: &["tide", "dead-language", "limit"],
                status: "active",
                summary: "潮汐记忆保存上限的早期设定被证伪，统一为 27 年，并埋下 36 小时语言代价。",
                section: "潮汐规则的确立",
                nodes: vec![
                    canon(
                        "c-803",
                        "2026-06-02",
                        &["苏弥", "潮汐守夜人"],
                        "潮汐可将海底城市的旧日回响推上岸，听者会短暂说出死语言",
                    ),
                    foreshadow(
                        "fo-703",
                        "2026-06-05",
                        &["潮汐守夜人"],
                        "早期设定：潮汐记忆可保存 40 年，被视为核心规则",
                    )
                    .causes(&["#c-803"]),
                    fact(
                        "f-801",
                        "2026-06-30",
                        &["档案馆"],
                        "连续性核对显示档案馆介质上限为 27 年，40 年设定与第一章冲突",
                    )
                    .falsifies(&["#fo-703"])
                    .cite("sources/2026-06-30-continuity-qa.md#L8-L12 \"需要核对的三处矛盾\""),
                    canon(
                        "c-804",
                        "2026-07-02",
                        &["苏弥", "档案馆"],
                        "统一设定：潮汐记忆上限 27 年；听者失去母语能力 36 小时",
                    )
                    .supersedes(&["#fo-703"])
                    .causes(&["#f-801"])
                    .links(&["#prin-402"]),
                ],
            },
            SeedCase {
                id: "ch04-siege-arcology",
                title: "第四章：穹顶围城与回声簿",
                track: "Main-Line",
                tags: &["arcology", "payoff", "echo-book"],
                status: "draft",
                summary: "回收第一章伏笔：抽签篡改与回声簿的家族责任正面冲突。",
                section: "伏笔回收与转折",
                nodes: vec![
                    scene(
                        "s-903",
                        "2026-07-20",
                        &["苏弥", "穹顶议会"],
                        "护盾抽签结果公布，苏弥当众指出回声簿的三处涂改痕迹",
                    )
                    .causes(&["#fo-701"]),
                    payoff(
                        "po-801",
                        "2026-07-22",
                        &["苏弥"],
                        "回收：第一章\"抽签被篡改\"伏笔，来源为家族留存的原始回声簿副本",
                    )
                    .causes(&["#s-903"])
                    .links(&["#prin-401"]),
                    draft(
                        "dr-702",
                        "2026-07-25",
                        &["苏弥", "潮汐守夜人"],
                        "草稿：潮汐守夜人实为上一纪元档案馆的守门人",
                    )
                    .folded()
                    .causes(&["#po-801"]),
                ],
            },
            SeedCase {
                id: "lore-timeline",
                title: "世界观：纪年与航行史",
                track: "Lore",
                tags: &["timeline", "calendars", "navigation"],
                status: "active",
                summary: "大裂隙纪元到残响纪元的纪年、航标灯熄灭与列车时刻表基准。",
                section: "纪年与航标",
                nodes: vec![
                    world_lore(
                        "l-802",
                        "2026-06-28",
                        &["档案馆"],
                        "大裂隙纪元第 41 年航标灯熄灭，此后进入残响纪",
                    ),
                    world_lore(
                        "l-803",
                        "2026-06-29",
                        &["盐漠列车"],
                        "列车时刻表以残响纪元年为基准，每 12 站设一次静默站",
                    )
                    .causes(&["#l-802"]),
                    guideline(
                        "g-801",
                        "2026-07-01",
                        &["叙事组"],
                        "写作规范：新增设定必须先核对纪年表，冲突以最早成文版本为准",
                    )
                    .depends_on(&["#l-802"])
                    .links(&["#prin-402"]),
                ],
            },
        ],
        invalidations: vec![SeedInvalidation {
            case_id: "ch03-tide-memory",
            node_id: "fo-703",
            date: "2026-06-30",
        }],
        branch: Some(SeedBranch {
            branch_id: "what-if/no-tide-rule",
            case_id: "ch03-tide-memory",
            pivot_node_id: "c-804",
            title: "反事实：保留 40 年潮汐上限",
            hypothesis: "若保留 40 年设定，第一章档案馆冲突将如何改写",
        }),
    }
}

fn draft(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("draft", id, t, e, c)
}
fn payoff(id: &str, t: &str, e: &[&str], c: &str) -> SeedNode {
    node("payoff", id, t, e, c)
}

// ─────────────────────────────────────────────────────────────────────────────
// Project 5 — Generated 120-node / 120-edge stress graph (`decision_os`)
// ─────────────────────────────────────────────────────────────────────────────

/// Day-of-year (1-based, 2026 is not a leap year) → `YYYY-MM-DD`.
fn iso_date_2026(day_of_year: u32) -> String {
    const MONTHS: [u32; 12] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let mut remaining = ((day_of_year.saturating_sub(1)) % 365) + 1;
    let mut month = 1u32;
    for len in MONTHS {
        if remaining <= len {
            break;
        }
        remaining -= len;
        month += 1;
    }
    format!("2026-{month:02}-{remaining:02}")
}

fn stress_mesh_project() -> SeedProject {
    let lines: [(&str, &str, &str, &[&str]); 3] = [
        (
            "stress-line-a-batches",
            "压测 A 线：批次质量与放行决策（40 节点）",
            "Line-A",
            &["质检-甲组", "机械师老吴", "A线机台"],
        ),
        (
            "stress-line-b-batches",
            "压测 B 线：来料波动与工艺窗口（40 节点）",
            "Line-B",
            &["质检-乙组", "工艺-陈工", "B线机台"],
        ),
        (
            "stress-warehouse-audit",
            "压测仓储：盘点差异与账实核对（40 节点）",
            "Warehouse",
            &["仓储-苏晴", "财务-李敏", "中心仓"],
        ),
    ];

    let mut cases: Vec<SeedCase> = Vec::new();
    for (line_index, (case_id, title, track, entities)) in lines.iter().enumerate() {
        let mut nodes: Vec<SeedNode> = Vec::new();
        let base_day = 10 + line_index as u32 * 110;
        for i in 0..40u32 {
            let date = iso_date_2026(base_day + i * 4);
            let id_prev = if i == 0 {
                None
            } else {
                Some(format!("#s-{line_index}-{:03}", i))
            };
            let station = format!("{} 号机台", (i % 6) + 1);
            let batch = format!("B{}{:04}", (b'A' + line_index as u8) as char, 1000 + i);
            let node = match i % 8 {
                0 => fact(
                    &format!("s-{line_index}-{:03}", i + 1),
                    &date,
                    entities,
                    &format!(
                        "{batch} 入库检验不合格项 {}，尺寸超差 {}μm",
                        (i % 4) + 1,
                        (i % 7) + 3
                    ),
                ),
                1 => note(
                    &format!("s-{line_index}-{:03}", i + 1),
                    &date,
                    entities,
                    &format!("推演：{batch} 异常与 {station}温区漂移相关，需核对温曲线"),
                ),
                2 => decision(
                    &format!("s-{line_index}-{:03}", i + 1),
                    &date,
                    entities,
                    &format!("决策：{batch} 全批返工，复检 {station} 并锁定同机台在制品"),
                ),
                3 => outcome(
                    &format!("s-{line_index}-{:03}", i + 1),
                    &date,
                    entities,
                    &format!("结果：{batch} 返工后合格率回升至 {}%", 94 + (i % 6)),
                ),
                4 => fact(
                    &format!("s-{line_index}-{:03}", i + 1),
                    &date,
                    entities,
                    &format!("{station}连续 3 批抽检稳定，温区回复到工艺窗口中心"),
                ),
                5 => idea(
                    &format!("s-{line_index}-{:03}", i + 1),
                    &date,
                    entities,
                    &format!("假说：{batch} 异常来自来料批次波动而非设备漂移"),
                )
                .folded(),
                6 => note(
                    &format!("s-{line_index}-{:03}", i + 1),
                    &date,
                    entities,
                    &format!(
                        "核算：{batch} 返工成本 {} 万元，交付延迟 {} 天",
                        (i % 5) + 1,
                        (i % 3) + 1
                    ),
                ),
                _ => decision(
                    &format!("s-{line_index}-{:03}", i + 1),
                    &date,
                    entities,
                    &format!("决策：把 {station}温区纳入每班次点检，异常 30 分钟内升级"),
                ),
            };
            let mut node = node;
            if let Some(prev) = &id_prev {
                node = node.causes(&[prev.as_str()]);
            }
            // Every 11th row is only *recorded* ~9 days after the event, exercising bi-temporal recall.
            if i % 11 == 3 {
                node = node.recorded(&iso_date_2026(base_day + i * 4 + 9));
            }
            if i == 5 {
                node = node.links(&["#prin-901"]);
            }
            if i == 21 {
                node = node.links(&["#prin-902"]);
            }
            if i == 34 {
                node = node.links(&["#prin-903"]);
            }
            if i >= 8 && i % 10 == 0 {
                node = node.supports(&[format!("#s-{line_index}-{:03}", i - 7).as_str()]);
            }
            nodes.push(node);
        }
        cases.push(SeedCase {
            id: case_id,
            title,
            track,
            tags: &["stress", "generated"],
            status: "active",
            summary: "自动生成的 40 节点压测案卷，用于验证大图谱布局、120fps 帧率与时间轴回溯。",
            section: "批次时间线与处置",
            nodes,
        });
    }

    SeedProject {
        cases,
        id: "proj-stress-mesh",
        name: "压测大图谱（120 节点 / 120+ 边）",
        mode: "decision_os",
        description: "自动生成的批次质量链条，用于验证四套布局算法、时间轴回溯、实体线程与帧率预算",
        sources: vec![SeedSource {
            path: "sources/2026-10-01-stress-fixture-note.md",
            body: r##"# 2026-10-01 压测夹具说明

> 类型：自由随写 / 测试夹具说明
> 关联卷宗：`cases/stress-line-a-batches.md`, `cases/stress-line-b-batches.md`, `cases/stress-warehouse-audit.md`

## 1. 生成规则
- 三个案卷各 40 个节点，节点按时间顺序 `<- causes` 串成链条，每 10 个节点补一条 `<- supports`。
- 日期覆盖 2026 全年，用于验证时间轴 scrubber 的历史切片与 `stale` 回溯。

## 2. 用途
- 布局算法（DAG 分层 / 时序脉冲 / 实体引力 / 紧凑矩阵）在 120 节点规模下的稳定性。
- 3D 沙盘在 120 节点 + 120 边下的帧率与拾取精度。
- FTS5 检索在批次号、机台号等短标识上的召回效果。
"##,
        }],
        principles: vec![
            SeedPrinciple {
                id: "prin-901",
                title: "异常批次先圈定范围再返工",
                tags: &["quality", "containment"],
                derived_from: &["stress-line-a-batches"],
                content: "批量异常先按机台与时间窗圈定影响范围，再决定返工与放行，避免全仓停摆。",
            },
            SeedPrinciple {
                id: "prin-902",
                title: "工艺窗口点检频率与漂移速率挂钩",
                tags: &["process", "spc"],
                derived_from: &["stress-line-b-batches"],
                content: "温区等关键工艺参数的点检频率应按漂移速率动态调整，而不是固定班次。",
            },
            SeedPrinciple {
                id: "prin-903",
                title: "账实差异必须当日闭环",
                tags: &["inventory", "audit"],
                derived_from: &["stress-warehouse-audit"],
                content: "盘点差异当日核对单据并闭环，隔日追溯成本呈指数上升。",
            },
        ],
        invalidations: vec![
            SeedInvalidation {
                case_id: "stress-line-a-batches",
                node_id: "s-0-006",
                date: "2026-02-20",
            },
            SeedInvalidation {
                case_id: "stress-line-b-batches",
                node_id: "s-1-014",
                date: "2026-06-18",
            },
            SeedInvalidation {
                case_id: "stress-warehouse-audit",
                node_id: "s-2-022",
                date: "2026-09-12",
            },
        ],
        branch: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_vault(tag: &str) -> std::path::PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("ks-{tag}-{}-{nonce}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn corpus_seeds_every_project_once_and_stays_rebuildable() {
        let root = temp_vault("demo-seed");
        fs::create_dir_all(&root).expect("temp vault");

        let created = seed_extra_demo_projects(&root).expect("seed corpus");
        assert_eq!(
            created,
            vec![
                "proj-atlas-growth",
                "proj-supply-chain",
                "proj-mobile-platform",
                "proj-orion-lore",
                "proj-stress-mesh",
            ]
        );

        // Every project must be a valid vault with indexed cases, principles and bi-temporal statuses.
        for id in &created {
            let project_root = root.join(".keystone").join("projects").join(id);
            assert!(
                project_root
                    .join("principles")
                    .join("core-principles.md")
                    .exists(),
                "{id} missing principles file"
            );
            let vault = Vault::open(&project_root).expect("open seeded project");
            let overview = vault.overview().expect("overview");
            assert!(overview.total_cases >= 4, "{id} has too few cases");
            assert!(overview.total_edges >= 10, "{id} has too few edges");
        }

        let stress_root = root
            .join(".keystone")
            .join("projects")
            .join("proj-stress-mesh");
        let stress = Vault::open(&stress_root).expect("open stress project");
        let stress_overview = stress.overview().expect("stress overview");
        assert!(
            stress_overview.active_nodes
                + stress_overview.stale_nodes
                + stress_overview.falsified_nodes
                >= 120,
            "stress graph must expose the generated 120-node corpus"
        );
        assert!(
            stress_overview.total_edges >= 100,
            "stress graph needs the full edge chain"
        );
        assert!(
            stress_overview.stale_nodes > 0,
            "stress graph must show a stale cascade"
        );
        assert!(
            stress_overview.falsified_nodes > 0,
            "stress graph must show falsified nodes"
        );

        // Re-seeding an existing vault must be a no-op (idempotent startup path).
        let second = seed_extra_demo_projects(&root).expect("re-seed corpus");
        assert!(
            second.is_empty(),
            "second seeding must create nothing: {second:?}"
        );

        let _ = fs::remove_dir_all(&root);
    }
}
