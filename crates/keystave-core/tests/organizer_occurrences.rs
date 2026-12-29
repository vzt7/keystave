//! Reconcile repeated causes and possible handoffs across separate sources.
use keystave_core::{
    vault::{OrganizerEdge, OrganizerNode, OrganizerProposal, OrganizerResult},
    Vault,
};

const BEFORE: &str = "接触器焊死";
const FUSE: &str = "保险丝熔断";
const AFTER: &str = "PLC断电";
const ALARM: &str = "声光报警";

fn add(vault: &mut Vault, number: usize, labels: &[&str]) -> OrganizerResult {
    let path = format!("sources/case-{number}.md");
    let text = labels.join("导致");
    vault.create_source_document(&path, &text).unwrap();
    let mut nodes: Vec<_> = labels
        .iter()
        .enumerate()
        .map(|(i, &label)| OrganizerNode {
            key: format!("n{i}"),
            kind: "fact".into(),
            topic: "设施故障".into(),
            content: label.to_owned(),
            line_start: 1,
            line_end: 1,
            edges: i
                .checked_sub(1)
                .map(|j| OrganizerEdge {
                    relation: "causes".into(),
                    target: format!("n{j}"),
                })
                .into_iter()
                .collect(),
        })
        .collect();
    if number % 2 == 1 {
        nodes.reverse();
    }
    vault
        .apply_organizer(
            &path,
            &text,
            &Default::default(),
            OrganizerProposal { nodes },
        )
        .unwrap()
}

#[test]
fn local_keys_at_either_end_of_a_split_chain_surface_the_crossing_for_review() {
    for reverse in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let first = &[BEFORE, FUSE][..];
        let second = &[FUSE, AFTER, ALARM][..];
        let (a, b) = if reverse {
            (second, first)
        } else {
            (first, second)
        };
        let old = add(&mut vault, 0, a);
        let new = add(&mut vault, 1, b);
        let (result, cause) = if reverse {
            (&old.aliases["n1"], &new.aliases["n1"])
        } else {
            (&new.aliases["n1"], &old.aliases["n1"])
        };
        let expected = if reverse {
            (cause.clone(), result.clone())
        } else {
            (result.clone(), cause.clone())
        };
        assert_eq!(new.junctions.into_iter().collect::<Vec<_>>(), [expected]);
        assert!(new.review.contains(result) && new.review.contains(cause));
        assert!(new.candidates.is_empty());
        let graph = vault.organizer_graph().unwrap();
        assert_eq!(graph.len(), 5);
        assert_eq!(graph.iter().map(|n| n.edges.len()).sum::<usize>(), 3);
        for (number, ids) in [(0, old.aliases), (1, new.aliases)] {
            for id in ids.values() {
                let item = graph.iter().find(|n| n.id == *id).unwrap();
                assert_eq!(item.sources, [format!("sources/case-{number}.md#L1")]);
            }
        }
    }
}

#[test]
fn duplicate_lookup_uses_connected_ids_even_if_the_first_text_match_is_another_report() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let first = add(&mut vault, 0, &[BEFORE, FUSE]);
    let other = add(&mut vault, 1, &[FUSE, AFTER]);
    assert_ne!(first.aliases["n1"], other.aliases["n0"]);
    for i in 2..=30 {
        let copy = add(&mut vault, i, &[FUSE, AFTER]);
        assert!(copy.mutation_id.is_none() && copy.node_ids.is_empty());
        assert!(copy.junctions.is_empty());
        assert_eq!(copy.review.len(), 2);
        assert!(other.aliases.values().all(|id| copy.review.contains(id)));
    }
    assert_eq!(vault.organizer_graph().unwrap().len(), 4);
}

#[test]
fn two_unconnected_fragments_do_not_hide_a_new_complete_chain() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    add(&mut vault, 0, &[BEFORE, FUSE]);
    add(&mut vault, 1, &[FUSE, AFTER]);
    let full = add(&mut vault, 2, &[BEFORE, FUSE, AFTER]);
    assert_eq!((full.node_ids.len(), full.edges), (3, 2));
    assert!(full.junctions.is_empty() && full.review.is_empty());
    let copy = add(&mut vault, 3, &[BEFORE, FUSE, AFTER]);
    assert!(copy.mutation_id.is_none());
    assert!(full.aliases.values().all(|id| copy.review.contains(id)));
}

#[test]
fn independent_events_sharing_a_middle_step_do_not_create_junctions() {
    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    let one = add(&mut vault, 0, &["甲厂短路", FUSE, "甲厂停机"]);
    let two = add(&mut vault, 1, &["乙厂短路", FUSE, "乙厂停机"]);
    assert_ne!(one.aliases["n1"], two.aliases["n1"]);
    assert_eq!((two.node_ids.len(), two.edges), (3, 2));
    assert!(two.junctions.is_empty() && two.review.is_empty());
}

#[test]
fn a_bare_junction_uses_only_compatible_predecessors_and_never_guesses_between_them() {
    for both_incoming in [false, true] {
        let tmp = tempfile::tempdir().unwrap();
        let mut vault = Vault::init_bare(tmp.path()).unwrap();
        let first = if both_incoming {
            add(&mut vault, 0, &["线路短路", FUSE])
        } else {
            add(&mut vault, 0, &[FUSE, ALARM])
        };
        let second = add(&mut vault, 1, &[BEFORE, FUSE]);
        let new = add(&mut vault, 2, &[FUSE, AFTER]);
        assert!(new.review.contains(&second.aliases["n1"]));
        assert!(new.review.contains(&new.aliases["n1"]));
        if both_incoming {
            assert!(new.review.contains(&first.aliases["n1"]));
            assert!(new.junctions.is_empty());
        } else {
            assert!(new
                .junctions
                .contains(&(new.aliases["n1"].clone(), second.aliases["n1"].clone())));
            assert_eq!(new.review.len(), 2);
        }
    }
}
