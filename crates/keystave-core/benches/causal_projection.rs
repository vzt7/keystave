//! Run with cargo bench -p keystave-core --bench causal_projection.
use criterion::{criterion_group, criterion_main, BenchmarkId, Criterion, Throughput};
use keystave_core::{
    vault::{OrganizerEdge, OrganizerNode, OrganizerProposal},
    Vault,
};
use std::time::Duration;

fn projection(c: &mut Criterion) {
    let mut group = c.benchmark_group("causal_projection");
    group
        .sample_size(10)
        .warm_up_time(Duration::from_millis(500))
        .measurement_time(Duration::from_secs(2));
    for n in [64, 256, 1024] {
        for (name, suffix) in [
            ("ordinary", "相关"),
            ("shared_prefix", "无关"),
            ("mixed", "无关"),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let mut vault = Vault::init_bare(dir.path()).unwrap();
            let paths = ["sources/log.md".to_owned()];
            let mut nodes = Vec::new();
            let mut body = String::new();
            let mut notes = String::new();
            for i in 1..=n {
                let cause = format!("油泵{i:04}过载");
                let effect = format!("联锁报警{i:04}");
                body.push_str(&format!("{cause}导致{effect}。\n"));
                notes.push_str(&format!("供电{i:04}与{effect}{suffix}。\n"));
                let node = |key, content, edges| OrganizerNode {
                    key,
                    content,
                    edges,
                    kind: "fact".into(),
                    topic: String::new(),
                    line_start: i,
                    line_end: i,
                };
                let key = format!("k{i}");
                nodes.push(node(key.clone(), cause, vec![]));
                nodes.push(node(
                    format!("b{i}"),
                    effect,
                    vec![OrganizerEdge {
                        relation: "causes".into(),
                        target: key,
                    }],
                ));
            }
            // Measure local revalidation only. Unrelated denials must not change the graph.
            vault.create_source_document(&paths[0], &body).unwrap();
            vault
                .apply_organizer(
                    &paths[0],
                    &body,
                    &Default::default(),
                    OrganizerProposal { nodes },
                )
                .unwrap();
            body.push_str(&notes);
            if name == "mixed" {
                body.push_str("联锁报警9999的唯一原因是通信中断。\n");
            }
            vault
                .save_source_document(&paths[0], &body, None, "editor-cm6")
                .unwrap();
            let active: usize = vault
                .db()
                .connection()
                .query_row(
                    "SELECT count(*) FROM edges WHERE relation='CAUSES' AND branch_id='main'",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(active, n);
            group.throughput(Throughput::Elements(n as u64));
            group.bench_function(BenchmarkId::new(name, n), |b| {
                b.iter(|| assert!(!vault.sync_causal_sources(&paths).unwrap()));
            });
        }
    }
    group.finish();
}
criterion_group!(benches, projection);
criterion_main!(benches);
