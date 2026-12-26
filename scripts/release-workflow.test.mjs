import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";

const source = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
const { jobs, env, on } = parse(source);
const draft = { id: 42, tag_name: "v1.2.3", draft: true, target_commitish: "commit-a" };

test("every release entry point stops at a draft for review", () => {
  assert.deepEqual(Object.keys(on.workflow_dispatch.inputs), ["prerelease"]);
  assert.doesNotMatch(source, /draft=false|make_latest|\/git\/refs|git push|gh release (create|edit)/i);
  const steps = jobs["build-artifacts"].steps;
  const desktop = steps.findIndex(s => s.uses?.startsWith("tauri-apps/tauri-action@"));
  assert.equal(steps[desktop].with.releaseDraft, true);
  assert.match(steps[desktop - 1].run, /CHECK_DRAFT/);
  const cli = steps.find(s => s.run?.includes("EXISTING_ASSET_ID"));
  assert.match(cli.run, /CHECK_DRAFT[\s\S]*EXISTING_ASSET_ID/);
  const finish = jobs["finalize-draft"].steps.at(-1).run;
  assert.match(finish, /CHECK_DRAFT[\s\S]*release-notes\.md[\s\S]*CHECK_DRAFT/);
  assert.match(finish, /Publish release[\s\S]*GITHUB_STEP_SUMMARY/);
});

test("a rerun refuses uploads to a published, replaced or retargeted draft", () => {
  for (const change of [{}, { draft: false }, { id: 43 }, { tag_name: "v1.2.4" }, { target_commitish: "commit-b" }]) {
    const result = spawnSync("jq", ["-e", env.CHECK_DRAFT], {
      env: { PATH: process.env.PATH, RELEASE_ID: "42", TAG: "v1.2.3", TARGET_SHA: "commit-a" },
      input: JSON.stringify({ ...draft, ...change }),
    });
    assert.equal(result.status === 0, !Object.keys(change).length, result.stderr.toString());
  }
});

// Run the actual preparation step against a local release list. Unknown calls fail closed.
function prepare(t, existing, event = "push", attempt = 1) {
  const cwd = mkdtempSync(join(tmpdir(), "keystave-draft-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const stubs = `
    git() { [[ "$1" == rev-parse ]] && return 1; return 99; }
    python3() { if [[ "$*" == *--print ]]; then echo 1.2.3; fi; }
    gh() {
      echo "$*" >> calls
      case "$*" in
        "api --paginate "*) echo "$EXISTING" ;;
        "api --method POST "*/generate-notes*) echo Notes ;;
        "api --method POST "*) echo 42 ;;
        "api --method PATCH "*) : ;;
        "api repos/example/app/releases/42") echo "$DRAFT" ;;
        *) return 99 ;;
      esac
    }
  `;
  const result = spawnSync("bash", ["-c", stubs + "\n" + jobs["prepare-release"].steps.find(s => s.id === "meta").run], {
    cwd,
    env: {
      PATH: process.env.PATH, CHECK_DRAFT: env.CHECK_DRAFT,
      GITHUB_EVENT_NAME: event, GITHUB_RUN_ATTEMPT: String(attempt),
      GITHUB_REPOSITORY: "example/app", GITHUB_SHA: "commit-a",
      GITHUB_OUTPUT: "output", GITHUB_STEP_SUMMARY: "summary", INPUT_PRERELEASE: "false",
      EXISTING: JSON.stringify(existing), DRAFT: JSON.stringify(draft),
    },
  });
  assert.equal(result.status, 0, result.stderr.toString());
  const read = file => readFileSync(join(cwd, file), "utf8");
  return { calls: read("calls"), output: read("output") };
}

test("new builds only create drafts and later pushes leave the review intact", t => {
  for (const event of ["push", "workflow_dispatch"]) {
    const created = prepare(t, [], event);
    assert.match(created.calls, /-F draft=true/);
    assert.match(created.output, /should_build=true/);
    const published = prepare(t, [{ ...draft, draft: false, html_url: "published" }], event);
    assert.doesNotMatch(published.calls, /--method/);
    assert.match(published.output, /should_build=false/);
  }
  const prior = [{ ...draft, target_commitish: "commit-b" }];
  for (const run of [prepare(t, prior), prepare(t, prior, "workflow_dispatch", 2)]) {
    assert.doesNotMatch(run.calls, /--method/);
    assert.match(run.output, /should_build=false/);
  }
  const rebuild = prepare(t, prior, "workflow_dispatch");
  assert.match(rebuild.calls, /PATCH .*target_commitish=commit-a/);
  assert.match(rebuild.output, /release_id=42/);
});

test("a tag pointing elsewhere stops finalization before any asset changes", t => {
  const cwd = mkdtempSync(join(tmpdir(), "keystave-finalize-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const stubs = `
    gh() { [[ "$*" == "api repos/example/app/releases/42" ]] || return 99; echo "$DRAFT"; }
    git() {
      case "$1" in
        ls-remote|rev-parse) echo commit-b ;;
        fetch) : ;;
        *) return 99 ;;
      esac
    }
    curl() { return 99; }
  `;
  const result = spawnSync("bash", ["-c", stubs + "\n" + jobs["finalize-draft"].steps.at(-1).run], {
    cwd,
    env: {
      PATH: process.env.PATH, CHECK_DRAFT: env.CHECK_DRAFT, DRAFT: JSON.stringify(draft),
      GITHUB_REPOSITORY: "example/app", RELEASE_ID: "42", TAG: "v1.2.3", TARGET_SHA: "commit-a",
    },
  });
  assert.equal(result.status, 1, result.stderr.toString());
  assert.match(result.stdout.toString(), /v1\.2\.3 no longer points to the built commit commit-a/);
});
