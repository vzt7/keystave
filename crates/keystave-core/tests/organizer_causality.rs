//! Directed causal paths must survive alias resolution, replay and source edits.
use std::fs;

use keystave_core::{
    vault::{
        organizer_revision, CorrectionDecision, OrganizerCauseReview, OrganizerEdge, OrganizerNode,
        OrganizerProposal, OrganizerState,
    },
    Vault,
};

const PATH: &str = "sources/pressure.md";
const NOTE: &str = "阀门堵塞导致水压下降，水压下降触发停机保护。";

fn step(key: &str, causes: &[&str]) -> OrganizerNode {
    let content = match key {
        "valve" => "阀门堵塞",
        "pressure" => "水压下降",
        "stop" => "停机保护触发",
        "alarm" => "警报响起",
        _ => panic!("unknown step"),
    };
    OrganizerNode {
        key: key.into(),
        topic: String::new(),
        kind: "fact".into(),
        content: content.into(),
        line_start: 1,
        line_end: 1,
        edges: causes
            .iter()
            .map(|target| OrganizerEdge {
                relation: "causes".into(),
                target: (*target).into(),
            })
            .collect(),
    }
}

fn chain(keys: &[&str]) -> OrganizerProposal {
    OrganizerProposal {
        nodes: keys
            .iter()
            .enumerate()
            .map(|(i, k)| step(k, &keys[i.saturating_sub(1)..i]))
            .collect(),
    }
}

// Verify the actual forward edges in the persisted graph, not just the proposal.
fn assert_path(vault: &Vault, ids: &[&str]) {
    let mut query = vault
        .db()
        .connection()
        .prepare(
            "SELECT count(*) FROM edges WHERE branch_id='main' AND relation='CAUSES'
         AND source_id=?1 AND target_id=?2",
        )
        .unwrap();
    for pair in ids.windows(2) {
        assert_eq!(
            query
                .query_row([pair[0], pair[1]], |r| r.get::<_, usize>(0))
                .unwrap(),
            1
        );
    }
}

#[test]
fn a_new_step_keeps_the_whole_overlapping_chain_with_its_own_citations() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let old_path = "sources/old.md";
    let old_note = "水压下降触发停机保护，停机保护触发后警报响起。";
    vault.create_source_document(old_path, old_note).unwrap();
    let old = vault
        .apply_organizer(
            old_path,
            old_note,
            &Default::default(),
            chain(&["pressure", "stop", "alarm"]),
        )
        .unwrap();
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let original = fs::read(&file).unwrap();
    let note = format!("{NOTE}停机保护触发后警报响起。");
    vault.create_source_document(PATH, &note).unwrap();
    let mut input = chain(&["valve", "pressure", "stop", "alarm"]);
    for node in &mut input.nodes {
        node.topic = "故障调查".into();
    }
    input.nodes.reverse();
    let saved = vault
        .apply_organizer(PATH, &note, &Default::default(), input.clone())
        .unwrap();
    assert_eq!((saved.node_ids.len(), saved.edges), (4, 3));
    assert!(saved.candidates.is_empty() && saved.review.is_empty());
    let id = &saved.aliases;
    assert_path(
        &vault,
        &[&id["valve"], &id["pressure"], &id["stop"], &id["alarm"]],
    );
    assert_path(
        &vault,
        &[
            &old.aliases["pressure"],
            &old.aliases["stop"],
            &old.aliases["alarm"],
        ],
    );
    let context = vault.organizer_context(PATH, &saved.state).unwrap();
    for key in ["pressure", "stop", "alarm"] {
        assert_ne!(id[key], old.aliases[key]);
        let node = context.iter().find(|node| node.id == id[key]).unwrap();
        assert_eq!(node.sources, [format!("{PATH}#L1")]);
    }
    input.nodes.reverse();
    let replay = vault
        .apply_organizer(PATH, &note, &saved.state, input)
        .unwrap();
    assert_eq!(replay.aliases, saved.aliases);
    assert!(replay.mutation_id.is_none());
    assert_eq!(fs::read(file).unwrap(), original);
}

#[test]
fn extending_the_end_of_a_chain_keeps_the_upstream_steps_too() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let old = "阀门堵塞导致水压下降。";
    vault.create_source_document("sources/old.md", old).unwrap();
    vault
        .apply_organizer(
            "sources/old.md",
            old,
            &Default::default(),
            chain(&["valve", "pressure"]),
        )
        .unwrap();
    vault.create_source_document(PATH, NOTE).unwrap();
    let saved = vault
        .apply_organizer(
            PATH,
            NOTE,
            &Default::default(),
            chain(&["valve", "pressure", "stop"]),
        )
        .unwrap();
    assert_eq!((saved.node_ids.len(), saved.edges), (3, 2));
    let id = &saved.aliases;
    assert_path(&vault, &[&id["valve"], &id["pressure"], &id["stop"]]);
}

#[test]
fn same_source_can_refine_a_direct_cause_without_losing_ids_or_undo() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let note = format!("{NOTE}停机保护触发后警报响起。");
    vault.create_source_document(PATH, &note).unwrap();
    let old = vault
        .apply_organizer(PATH, &note, &Default::default(), chain(&["valve", "alarm"]))
        .unwrap();
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let original = fs::read(&file).unwrap();
    let mut input = chain(&["valve", "pressure", "stop", "alarm"]);
    input.nodes.reverse();
    let saved = vault
        .apply_organizer(PATH, &note, &old.state, input.clone())
        .unwrap();
    assert!(saved.review.is_empty());
    assert_eq!(saved.edges, 3);
    let id = &saved.aliases;
    for key in ["valve", "alarm"] {
        assert_eq!(id[key], old.aliases[key]);
    }
    assert_path(
        &vault,
        &[&id["valve"], &id["pressure"], &id["stop"], &id["alarm"]],
    );
    let all = vault.organizer_context(PATH, &saved.state).unwrap();
    assert!(all.iter().all(|n| n.sources == [format!("{PATH}#L1")]));
    let replay = vault
        .apply_organizer(PATH, &note, &saved.state, input)
        .unwrap();
    assert!(replay.review.is_empty() && replay.mutation_id.is_none());
    vault
        .undo_mutation(Some(saved.mutation_id.as_deref().unwrap()))
        .unwrap();
    assert_eq!(fs::read(file).unwrap(), original);
}

#[test]
fn refinement_requires_every_original_cause_in_the_same_direction() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let note = "阀门堵塞和警报响起导致水压下降，水压下降触发停机保护。";
    vault.create_source_document(PATH, note).unwrap();
    let old = vault
        .apply_organizer(
            PATH,
            note,
            &Default::default(),
            OrganizerProposal {
                nodes: vec![
                    step("valve", &[]),
                    step("alarm", &[]),
                    step("stop", &["valve", "alarm"]),
                ],
            },
        )
        .unwrap();
    let refined = OrganizerProposal {
        nodes: vec![
            step("valve", &[]),
            step("alarm", &[]),
            step("pressure", &["valve", "alarm"]),
            step("stop", &["pressure"]),
        ],
    };
    let before = vault.db().project_revision().unwrap();
    for variant in ["missing", "weak", "reverse", "omitted"] {
        let mut input = refined.clone();
        match variant {
            "missing" => input.nodes[2].edges.truncate(1),
            "weak" => input.nodes[2].edges[0].relation = "supports".into(),
            "reverse" => input.nodes[0] = step("valve", &["stop"]),
            _ => {
                input.nodes[2].edges[0].target = old.aliases["valve"].clone();
                input.nodes.remove(0);
            }
        }
        let held = vault
            .apply_organizer(PATH, note, &old.state, input)
            .unwrap();
        assert!(
            held.preserve_evidence && held.mutation_id.is_none(),
            "{variant}"
        );
        assert_eq!(vault.db().project_revision().unwrap(), before);
    }
    let saved = vault
        .apply_organizer(PATH, note, &old.state, refined)
        .unwrap();
    assert!(saved.review.is_empty());
    for cause in ["valve", "alarm"] {
        assert_path(
            &vault,
            &[
                &old.aliases[cause],
                &saved.aliases["pressure"],
                &old.aliases["stop"],
            ],
        );
    }
}

#[test]
fn an_existing_detour_cannot_hide_the_loss_of_an_independent_direct_cause() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    vault.create_source_document(PATH, NOTE).unwrap();
    let mut original = chain(&["valve", "pressure", "stop"]);
    original.nodes[2] = step("stop", &["pressure", "valve"]);
    let old = vault
        .apply_organizer(PATH, NOTE, &Default::default(), original)
        .unwrap();
    let result = vault
        .apply_organizer(
            PATH,
            NOTE,
            &old.state,
            chain(&["valve", "pressure", "stop"]),
        )
        .unwrap();
    assert!(result.preserve_evidence && result.mutation_id.is_none());
    assert_path(&vault, &[&old.aliases["valve"], &old.aliases["stop"]]);
}

#[test]
fn formatting_never_authorizes_a_downgrade_or_weakens_freshness_checks() {
    use std::collections::BTreeMap;
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let note = "水压下降触发停机保护。";
    vault.create_source_document(PATH, note).unwrap();
    let mut input = chain(&["pressure", "stop"]);
    let old = vault
        .apply_organizer(PATH, note, &Default::default(), input.clone())
        .unwrap();
    let original = fs::read(tmp.path().join(".keystave/cases/organized-notes.md")).unwrap();
    input.nodes[1].edges[0].relation = "links".into();
    let mut state = old.state;
    for text in [
        format!("{note}\n"),
        format!("\u{feff}  {note}  \r\n\r\n"),
        format!("{note}\t"),
    ] {
        fs::write(tmp.path().join("pressure.md"), &text).unwrap();
        assert!(vault
            .apply_organizer(PATH, note, &state, input.clone())
            .is_err());
        let stale = BTreeMap::from([(PATH.to_owned(), state.clone())]);
        assert!(vault
            .apply_organizer_links(&stale, &BTreeMap::new(), &[])
            .is_err());
        let held = vault
            .apply_organizer(PATH, &text, &state, input.clone())
            .unwrap();
        assert!(held.preserve_evidence && held.mutation_id.is_none());
        assert_eq!(held.review.len(), 2);
        assert_eq!(
            fs::read(tmp.path().join(".keystave/cases/organized-notes.md")).unwrap(),
            original
        );
        state = held.state;
        let current = BTreeMap::from([(PATH.to_owned(), state.clone())]);
        vault
            .apply_organizer_links(&current, &BTreeMap::new(), &[])
            .unwrap();
    }
    let corrected = "水压下降与停机保护同时出现，尚不能确定因果。";
    fs::write(tmp.path().join("pressure.md"), corrected).unwrap();
    let changed = vault
        .apply_organizer(PATH, corrected, &state, input)
        .unwrap();
    assert!(changed.mutation_id.is_some() && changed.review.is_empty());
    assert_eq!(changed.aliases, old.aliases);
    assert_eq!(
        vault
            .organizer_context(PATH, &changed.state)
            .unwrap()
            .iter()
            .find(|n| n.id == old.aliases["stop"])
            .unwrap()
            .edges[0]
            .relation,
        "links"
    );
}

fn decide(
    v: &mut Vault,
    states: impl IntoIterator<Item = OrganizerState>,
    review: OrganizerCauseReview,
    keep: bool,
) -> keystave_core::Result<()> {
    let states = states
        .into_iter()
        .map(|s| (s.path().to_owned(), s))
        .collect();
    let versions = v
        .organizer_graph()?
        .iter()
        .map(|n| (n.id.clone(), organizer_revision(n)))
        .collect();
    v.resolve_organizer_links(&states, &versions, &[], &[], &[(review, keep)])?;
    Ok(())
}

#[test]
fn a_legacy_projection_is_rechecked_once_per_commit_even_with_current_proofs(
) -> keystave_core::Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut vault = Vault::init_bare(tmp.path())?;
    let text = "甲厂事故125：阀门堵塞导致水压下降。";
    vault.create_source_document(PATH, text)?;
    vault.apply_organizer(
        PATH,
        text,
        &Default::default(),
        chain(&["valve", "pressure"]),
    )?;
    vault.save_source_document(
        PATH,
        "甲厂事故125：水压下降导致阀门堵塞。",
        None,
        "editor-cm6",
    )?;
    assert_eq!(vault.organizer_projected_review_count()?, 1);
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let original = fs::read(&file)?;
    // Some older clients accept the same proof format but even opening a
    // project in them can reactivate a disputed edge without touching a file.
    let writer = rusqlite::Connection::open(tmp.path().join(".keystave/graph.sqlite"))?;
    let reactivate = || {
        writer.execute_batch(
            "BEGIN IMMEDIATE;
         UPDATE cause_proofs SET blocked=0;
         INSERT INTO edges (source_id,target_id,case_id,relation)
             SELECT cause,effect,case_id,'CAUSES' FROM cause_proofs;
         UPDATE project_revision SET generation=generation+1,graph=generation+1;
         COMMIT;",
        )
    };
    reactivate()?;
    let bad = vault.db().project_revision()?;
    vault.db().connection().execute_batch(
        "CREATE TEMP TRIGGER fail_recheck BEFORE UPDATE ON project_revision
         BEGIN SELECT RAISE(ABORT,'interrupted'); END;",
    )?;
    assert!(vault.refresh_external_projection().is_err());
    assert_eq!(vault.db().project_revision()?, bad);
    assert_eq!(vault.organizer_projected_review_count()?, 0);
    vault
        .db()
        .connection()
        .execute_batch("DROP TRIGGER fail_recheck")?;
    let scene = vault.compute_layout(false, false)?;
    assert!(scene.edges.is_empty());
    assert_eq!(scene.project_revision.graph, bad.generation + 1);
    assert_eq!(vault.organizer_projected_review_count()?, 1);
    let changes = vault.db().connection().total_changes();
    assert!(!vault.refresh_external_projection()?);
    assert_eq!(changes, vault.db().connection().total_changes());

    // A write can arrive before the next read. It must repair the graph
    // in its transaction and publish just one new generation.
    reactivate()?;
    let old = vault.db().project_revision()?;
    vault.create_source_document("sources/other.md", "交接班")?;
    let repaired = vault.db().project_revision()?;
    assert_eq!(repaired.graph, old.generation + 1);
    assert_eq!(repaired.files, repaired.graph);
    assert_eq!(vault.organizer_projected_review_count()?, 1);
    assert_eq!(fs::read(file)?, original);
    Ok(())
}

#[test]
fn pre_proof_writers_cannot_diverge_the_edge_table_from_review() -> keystave_core::Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut v = Vault::init_bare(tmp.path())?;
    v.create_source_document(PATH, NOTE)?;
    let r = v.apply_organizer(
        PATH,
        NOTE,
        &Default::default(),
        chain(&["valve", "pressure"]),
    )?;
    let ids = [r.aliases["valve"].as_str(), r.aliases["pressure"].as_str()];
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let original = fs::read(&file)?;
    let writer = rusqlite::Connection::open(tmp.path().join(".keystave/graph.sqlite"))?;
    for reopen in [false, true] {
        v.save_source_document(PATH, "原记录已作废。", None, "editor-cm6")?;
        assert_eq!(v.organizer_projected_review_count()?, 1);
        // A pre-proof indexer writes every authored edge and leaves the
        // newer verdict intact. Recomputing the verdict alone changes nothing.
        if !reopen {
            // The newer proof index can survive an older rebuild of nodes.
            writer.execute_batch("ALTER TABLE nodes DROP COLUMN cascade_stale")?;
        }
        writer.execute_batch(
            "BEGIN IMMEDIATE;
             INSERT INTO edges (source_id,target_id,case_id,relation)
                SELECT cause,effect,case_id,'CAUSES' FROM cause_proofs WHERE blocked!=0;
             UPDATE project_revision SET generation=generation+1,graph=generation+1;
             COMMIT;",
        )?;
        assert_path(&v, &ids);
        if reopen {
            v = Vault::open(tmp.path())?;
        }
        assert!(v.compute_layout(false, false)?.edges.is_empty());
        assert_eq!(v.organizer_projected_review_count()?, 1);
        v.save_source_document(PATH, NOTE, None, "editor-cm6")?;
        assert_path(&v, &ids);
        // An omitted active edge also needs replay before the first scene.
        writer.execute_batch(
            "BEGIN IMMEDIATE;
             DELETE FROM edges;
             UPDATE project_revision SET generation=generation+1,graph=generation+1;
             COMMIT;",
        )?;
        if reopen {
            v = Vault::open(tmp.path())?;
        }
        assert_eq!(v.compute_layout(false, false)?.edges.len(), 1);
        assert_path(&v, &ids);
        assert_eq!(fs::read(&file)?, original);
    }
    writer.execute_batch(
        "BEGIN IMMEDIATE;
         DROP INDEX cause_points_unread_v2;
         ALTER TABLE cause_points DROP COLUMN proof_version;
         ALTER TABLE cause_reservations DROP COLUMN lhs;
         UPDATE project_revision SET generation=generation+1,graph=generation+1;
         COMMIT;",
    )?;
    v.refresh_external_projection()?;
    v.db()
        .connection()
        .prepare("SELECT lhs FROM cause_reservations")?;
    assert_path(&v, &ids);
    Ok(())
}

#[test]
fn inherited_citations_recover_even_when_the_branch_digest_still_matches(
) -> keystave_core::Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut v = Vault::init_bare(tmp.path())?;
    v.create_source_document(PATH, NOTE)?;
    let r = v.apply_organizer(
        PATH,
        NOTE,
        &Default::default(),
        chain(&["valve", "pressure"]),
    )?;
    let branch = "what-if/alternate";
    v.branch_what_if(&keystave_core::BranchWhatIfRequest {
        branch_id: branch.into(),
        parent_branch_id: "main".into(),
        pivot_node_id: r.aliases["valve"].clone(),
        case_id: "organized-notes".into(),
        title: "Alternate".into(),
        hypothesis: "Alternative operation".into(),
        nodes: vec![],
    })?;
    let file = tmp.path().join(".keystave/what-if/alternate.md");
    let original = fs::read(&file)?;
    let inspect = |v: &Vault| {
        v.db().connection().query_row(
            "SELECT n.sources_json,b.generation_id,b.projection_hash
             FROM nodes n JOIN branches b USING(branch_id) WHERE n.branch_id=?1 AND n.id=?2",
            [branch, r.aliases["pressure"].as_str()],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Vec<u8>>(2)?,
                ))
            },
        )
    };
    let baseline = inspect(&v)?;
    assert!(baseline.0.contains(PATH));
    // The old parser dropped a citation. Main may already have recovered
    // in another window while the branch still has a matching cache key.
    let other = rusqlite::Connection::open(tmp.path().join(".keystave/graph.sqlite"))?;
    for branch_only in [false, true] {
        other.execute(
            "UPDATE nodes SET sources_json='[]' WHERE id=?1 AND (branch_id!='main' OR ?2=0)",
            rusqlite::params![r.aliases["pressure"], branch_only],
        )?;
        other.execute(
            "UPDATE project_revision SET generation=generation+1,graph=generation+1",
            [],
        )?;
        assert_eq!(inspect(&v)?.0, "[]");
        v.refresh_external_projection()?;
        assert_eq!(inspect(&v)?, baseline);
        assert_eq!(fs::read(&file)?, original);
        let stable = v.db().project_revision()?;
        v = Vault::open(tmp.path())?;
        assert_eq!(v.db().project_revision()?, stable);
    }
    Ok(())
}

#[test]
fn an_old_writer_cannot_erase_a_separate_statement() -> keystave_core::Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut v = Vault::init_bare(tmp.path())?;
    let other = "sources/valve.md";
    let source = "甲厂事故125：阀门堵塞。";
    let result = "甲厂事故125：水压下降。\n甲厂事故125：阀门堵塞导致水压下降。";
    v.create_source_document(other, source)?;
    v.create_source_document(PATH, result)?;
    let a = v.apply_organizer(other, source, &Default::default(), chain(&["valve"]))?;
    let b = v.apply_organizer(PATH, result, &Default::default(), chain(&["pressure"]))?;
    let ids = [a.aliases["valve"].as_str(), b.aliases["pressure"].as_str()];
    let claim = OrganizerCauseReview {
        cause: ids[0].into(),
        effect: ids[1].into(),
        suspended: false,
        deferred: false,
        decision: CorrectionDecision::Confirm,
        line_start: 2,
        line_end: 2,
        revision: String::new(),
        incident: None,
        summary: String::new(),
    };
    decide(&mut v, [a.state, b.state], claim, true)?;
    let proof = |v: &Vault| {
        v.db()
            .connection()
            .query_row("SELECT lhs,rhs FROM cause_proofs", [], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
    };
    let signed = proof(&v)?;
    assert!(signed.1.contains('+'));
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let original = fs::read(&file)?;
    // The old parser drops the compound proof, yet the case hash still matches.
    // A rebuild also drops the version column even if the vault remains open.
    for (version, rebuild, reopen) in [
        (0, false, false),
        (0, false, true),
        (1, true, true),
        (1, true, false),
        (1, false, false),
        (1, false, true),
    ] {
        v.db().connection().execute_batch(
            "DELETE FROM edges WHERE relation='CAUSES';
             UPDATE cause_proofs SET lhs='', rhs='', blocked=1;",
        )?;
        v.db()
            .connection()
            .execute("UPDATE cause_points SET proof_version=?1", [version])?;
        if rebuild {
            v.db().connection().execute_batch(
                "DROP INDEX cause_points_unread_v2;
                 ALTER TABLE cause_points DROP COLUMN proof_version;",
            )?;
        }
        if reopen {
            v = Vault::open(tmp.path())?;
        } else {
            // An unrelated write must see the same baseline as a fresh opener.
            let path = format!("sources/unrelated-{version}-{rebuild}.md");
            v.create_source_document(&path, "交接班")?;
        }
        assert_eq!(proof(&v)?, signed);
        assert_path(&v, &ids);
        assert_eq!(fs::read(&file)?, original);
    }
    Ok(())
}

#[test]
fn interrupted_replay_recovers_withdrawals_before_extraction() -> keystave_core::Result<()> {
    let tmp = tempfile::tempdir()?;
    let mut v = Vault::init_bare(tmp.path())?;
    let note = "甲厂事故125：阀门堵塞导致水压下降。";
    let disputed = format!("{note}\n甲厂事故125：阀门堵塞与水压下降无关。");
    let proposal = || chain(&["valve", "pressure"]);
    v.create_source_document(PATH, &disputed)?;
    let held = v.apply_organizer(PATH, &disputed, &Default::default(), proposal())?;
    let review = v.organizer_projected_reviews()?.pop().unwrap().1;
    decide(&mut v, [held.state], review, false)?;
    // Only the signed withdrawal in the case still identifies this incident.
    v.save_source_document(PATH, "原始记录已归档。", None, "editor-cm6")?;
    v.rebuild()?;
    let file = tmp.path().join(".keystave/cases/organized-notes.md");
    let before = fs::read_to_string(&file)?;

    let receipt = |vault: &Vault| {
        vault
            .db()
            .connection()
            .query_row("SELECT rhs FROM cause_reservations", [], |r| {
                r.get::<_, Option<String>>(0)
            })
    };
    let legacy_write = |vault: &Vault| {
        vault.db().connection().execute_batch(
            "UPDATE cause_points SET proof_version=0;
             INSERT OR REPLACE INTO cause_reservations(effect,cause)
             SELECT effect,cause FROM cause_reservations;",
        )
    };
    let signed = receipt(&v)?;
    assert!(signed.as_ref().is_some_and(|s| !s.is_empty()));

    // A pre-proof parser can stop before @source, even on a withdrawal
    // with no active proof to trigger a check on open.
    let citation = |vault: &Vault| {
        vault.db().connection().query_row(
            "SELECT sources_json FROM nodes WHERE branch_id='main' AND id IN
             (SELECT effect FROM cause_reservations)",
            [],
            |r| r.get::<_, String>(0),
        )
    };
    let expected = citation(&v)?;
    assert!(expected.contains(PATH));
    for reopen in [false, true] {
        v.db().connection().execute_batch(
            "UPDATE nodes SET sources_json='[]' WHERE id IN (SELECT effect FROM cause_reservations);
             UPDATE project_revision SET generation=generation+1,graph=generation+1;",
        )?;
        if reopen {
            v = Vault::open(tmp.path())?;
        } else {
            v.refresh_external_projection()?;
        }
        assert_eq!(citation(&v)?, expected);
        assert_eq!(receipt(&v)?, signed);
    }

    // An earlier upgrade added the column without replaying the Markdown.
    v.db().connection().execute_batch(
        "DROP INDEX IF EXISTS cause_reservations_by_cause;
         DROP INDEX IF EXISTS cause_reservations_cause;
         UPDATE cause_reservations SET rhs='';",
    )?;
    fs::write(&file, [0xff])?;
    assert!(Vault::open(tmp.path()).is_err());
    assert_ne!(receipt(&v)?, signed);
    fs::write(&file, &before)?;

    v = Vault::open(tmp.path())?;
    assert_eq!(receipt(&v)?, signed);
    // An unfamiliar proof can also stop an earlier parser before it
    // sees the source and withdrawal. There is no reservation to inspect.
    v.db().connection().execute_batch(
        "DROP INDEX cause_points_unread_v2;
         ALTER TABLE cause_points DROP COLUMN proof_version;
         UPDATE cause_points SET path='' WHERE id IN (SELECT effect FROM cause_reservations);
         DELETE FROM cause_reservations;",
    )?;
    // A parser upgrade should not touch unrelated Markdown.
    let unrelated = file.with_file_name("manual.md");
    fs::write(&unrelated, [0xff])?;
    v = Vault::open(tmp.path())?;
    assert_eq!(receipt(&v)?, signed);
    fs::remove_file(unrelated)?;
    for (path, reopen) in [("sources/second.md", true), ("sources/third.md", false)] {
        v.create_source_document(path, note)?;
        // An older writer can re-index this case using only its two IDs
        // even after the schema upgrade. Test both open and live sync.
        legacy_write(&v)?;
        assert_eq!(receipt(&v)?, None);
        if reopen {
            v = Vault::open(tmp.path())?;
            assert_eq!(receipt(&v)?, signed);
        }
        let result = v.apply_organizer(path, note, &Default::default(), proposal())?;
        assert_eq!((result.node_ids.len(), result.edges), (0, 0));
        assert_eq!(receipt(&v)?, signed);
        v.rebuild()?;
        v = Vault::open(tmp.path())?;
        assert_eq!(fs::read_to_string(&file)?, before);
        assert_eq!(v.organizer_graph()?.len(), 2);
    }

    // No evidence can be recovered if it was never written.
    let unsigned = before
        .lines()
        .filter(|l| !l.contains("@cause-proof"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&file, &unsigned)?;
    v.sync_all()?;
    legacy_write(&v)?;
    v = Vault::open(tmp.path())?;
    let revision = v.db().project_revision()?;
    v = Vault::open(tmp.path())?;
    assert_eq!(v.db().project_revision()?, revision);
    assert_eq!(receipt(&v)?, None);
    assert_eq!(fs::read_to_string(&file)?, unsigned);
    Ok(())
}

#[test]
fn legacy_checkpoints_still_protect_trailing_newline_edits() {
    for prefix in ["", "\u{feff}"] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let previous = format!("{prefix}{NOTE}");
        vault.create_source_document(PATH, &previous).unwrap();
        let mut input = chain(&["valve", "pressure", "stop"]);
        let old = vault
            .apply_organizer(PATH, &previous, &Default::default(), input.clone())
            .unwrap();
        let mut legacy = serde_json::to_value(old.state).unwrap();
        legacy.as_object_mut().unwrap().remove("evidence");
        let legacy = serde_json::from_value(legacy).unwrap();
        let text = format!("{prefix}{NOTE}\n");
        fs::write(tmp.path().join("pressure.md"), &text).unwrap();
        input.nodes[2].edges.clear();
        let held = vault.apply_organizer(PATH, &text, &legacy, input).unwrap();
        assert!(held.preserve_evidence && held.mutation_id.is_none());
        assert_path(
            &vault,
            &[
                &old.aliases["valve"],
                &old.aliases["pressure"],
                &old.aliases["stop"],
            ],
        );
    }
}

#[test]
fn moved_lines_reanchor_verified_points_even_if_proposal_drops_a_step() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let original = "阀门堵塞导致水压下降。\n\n水压下降触发停机保护。";
    let shifted = "\n\n  阀门堵塞导致水压下降。  \r\n水压下降触发停机保护。\r\n";
    vault.create_source_document(PATH, original).unwrap();
    let mut input = chain(&["valve", "pressure", "stop"]);
    input.nodes[1].line_end = 3;
    input.nodes[2].line_start = 3;
    input.nodes[2].line_end = 3;
    let old = vault
        .apply_organizer(PATH, original, &Default::default(), input.clone())
        .unwrap();
    fs::write(tmp.path().join("pressure.md"), shifted).unwrap();
    let mut broken = chain(&["valve", "stop"]);
    for n in &mut broken.nodes {
        n.line_start = 3;
        n.line_end = 3;
    }
    let held = vault
        .apply_organizer(PATH, shifted, &old.state, broken)
        .unwrap();
    assert!(held.preserve_evidence && held.mutation_id.is_some());
    let context = vault.organizer_context(PATH, &held.state).unwrap();
    for (k, start, end, anchor) in [
        ("valve", 3, 3, "L3"),
        ("pressure", 3, 4, "L3-L4"),
        ("stop", 4, 4, "L4"),
    ] {
        let node = context.iter().find(|n| n.id == old.aliases[k]).unwrap();
        assert!(node.owned);
        assert_eq!(node.sources, [format!("{PATH}#{anchor}")]);
        let row = input.nodes.iter_mut().find(|n| n.key == k).unwrap();
        row.line_start = start;
        row.line_end = end;
    }
    let next = vault
        .apply_organizer(PATH, shifted, &held.state, input)
        .unwrap();
    assert!(next.mutation_id.is_none() && next.review.is_empty());
    assert_eq!(next.aliases, old.aliases);
}

#[test]
fn removing_a_final_blank_line_cannot_leave_an_out_of_bounds_anchor() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let old_text = format!("{NOTE}\n\n");
    let new_text = format!("{NOTE}\n");
    vault.create_source_document(PATH, &old_text).unwrap();
    let mut input = chain(&["valve", "pressure", "stop"]);
    input.nodes[1].line_end = 2;
    let old = vault
        .apply_organizer(PATH, &old_text, &Default::default(), input)
        .unwrap();
    let state = serde_json::from_slice(&serde_json::to_vec(&old.state).unwrap()).unwrap();
    fs::write(tmp.path().join("pressure.md"), &new_text).unwrap();
    let held = vault
        .apply_organizer(PATH, &new_text, &state, chain(&["valve", "stop"]))
        .unwrap();
    assert!(held.preserve_evidence && held.mutation_id.is_some());
    let nodes = vault.organizer_context(PATH, &held.state).unwrap();
    assert!(nodes
        .iter()
        .all(|n| n.owned && n.sources == [format!("{PATH}#L1")]));
    assert_path(
        &vault,
        &[
            &old.aliases["valve"],
            &old.aliases["pressure"],
            &old.aliases["stop"],
        ],
    );
}
