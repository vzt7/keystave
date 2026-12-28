// Offline Chromium, production webview bundle and the Rust workbench.
// Only model transport is replaced. Never use a developer's home or credentials.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { openAiSseChunks, REPO_ROOT } from "../agentic-e2e/harness.ts";
import { modelPackage } from "../agentic-e2e/organizerModel.ts";
import { boot } from "./workbench.mjs";
import { openFolder, submit } from "./scenarios.mjs";

const plan = "三位成员要工作到 19:00。\n因此读书会定在周五 19:30 开始。";
const bus = "这场共读活动必须在 20:40 前结束，因为末班车在 21:00 发车。";
const earlier = bus.replace("20:40", "20:10").replace("21:00", "20:30");
const correction = "# 交通更正\n" + bus.replace("20:40", "19:10").replace("21:00", "19:30");

function fixtureReply(body) {
  const { source, related, pairs, points } = JSON.parse(body.messages[1].content);
  if (pairs) {
    return { decisions: pairs.map(([from, target]) => {
      const pair = points.filter(p => p.id === from || p.id === target);
      const start = pair.find(p => p.content.includes("周五 19:30"));
      const end = pair.find(p => p.content.includes("共读活动"));
      // Saturday's sign-in also mentions the club but has no bearing on Friday's timing.
      return start && end ? { from: end.id, target: start.id, relation: "links" } :
        { from, target, relation: "none" };
    }) };
  }
  const row = (i, key, kind, content, edges = []) =>
    ({ line_start: i, line_end: i, key, kind, content, edges,
      topic: key === "staff" ? "人员排班" : source[0][1].includes("三位") ? "读书会安排" : "公共交通",
      concepts: kind === "decision" ? ["读书会"] : [] });
  const cause = target => ({ relation: "causes", target });
  const [i, line] = source.at(-1);
  if (source[0][1].includes("三位")) {
    return { review: "", nodes: [
      row(1, "staff", "fact", source[0][1]),
      row(i, "club", "decision", line, [cause("staff")]),
    ] };
  }
  const old = kind => related.find(n => n.owned && n.kind === kind)?.id ?? kind;
  // Deliberately leave the initial cross-note match for the second pass.
  // When the source changes, keep the still-valid association if present.
  const prior = related.find(n => n.owned && n.kind === "decision")?.edges.filter(e => e.relation === "links") ?? [];
  const [end, lastBus] = line.split("，因为");
  return { review: line.includes("19:10") ? "请复核读书会时间，结束时间早于开始时间。" : "", nodes: [
    row(i, old("fact"), "fact", lastBus),
    row(i, old("decision"), "decision", end, [cause(old("fact")), ...prior]),
  ] };
}

export async function bindModel(page, respond) {
  await page.exposeFunction("organizerReply", respond);
  await page.addInitScript(() => {
    let api;
    const previous = window.__TAURI__;
    Object.defineProperty(window, "__TAURI__", {
      configurable: true, get: () => api, set(value) {
        api = value;
        const call = value.core.invoke;
        api.core.Channel = class { onmessage = () => {}; };
        api.core.invoke = async (cmd, args = {}) => {
          if (cmd === "byok_proxy_cancel") return;
          if (cmd !== "byok_proxy_stream") return call(cmd, args);
          window.organizerReply(args.body, args.scope).then(({ events = [], outcome = { status: 200, body: null } }) => {
            for (const data of events) args.onEvent.onmessage({ kind: "data", data });
            args.onEvent.onmessage({ kind: "done", outcome });
          }, err => args.onEvent.onmessage({ kind: "error", message: String(err) }));
        };
      },
    });
    if (previous) window.__TAURI__ = previous;
  });
}

async function chooseEffort(page, output) {
  await page.locator("#agent-model-pill").click();
  const menu = page.locator("#agent-model-switcher-popover");
  const selected = menu.locator('[role="menuitemradio"][aria-checked="true"]');
  assert.equal(await selected.evaluate(el => getComputedStyle(el, "::after").content), "none");
  assert.equal(await page.locator("#agent-model-scope-tag").evaluate(el => getComputedStyle(el, "::before").content), "none");
  const chat = menu.locator('[data-scope="chat"]');
  const extract = menu.locator('[data-scope="extract"]');
  await chat.locator("input").press("End");
  const axis = extract.locator(".ap-effort-axis");
  const { x, y, width, height } = await axis.boundingBox();
  const wave = await extract.locator("canvas").evaluateHandle(canvas => {
    let resets = 0;
    const observer = new MutationObserver(records => { resets += records.length; });
    observer.observe(canvas, { attributes: true, attributeFilter: ["width", "height"] });
    return () => {
      observer.disconnect();
      return canvas.isConnected && resets === 0;
    };
  });
  await page.mouse.move(x, y + height / 2);
  await page.mouse.down();
  for (const position of [1, 0, 1, 0, 0.46]) {
    await page.mouse.move(x + width * position, y + height / 2, { steps: 4 });
    assert.ok(await extract.evaluate(row => {
      const rect = selector => row.querySelector(selector).getBoundingClientRect();
      const thumb = rect(".ap-effort-travel span");
      const edge = rect(".ap-effort-fill").right;
      return Math.abs(edge - thumb.left - thumb.width / 2) < 0.5 &&
        Math.abs(rect("canvas").left - rect(".ap-effort-track").left) < 0.5 &&
        getComputedStyle(row.querySelector(".ap-effort-travel")).transitionDuration === "0s";
    }), "The fill must stay under the thumb and the wave must stay anchored during fast reversals");
  }
  assert.ok(await wave.evaluate(unchanged => unchanged()), "Reaching the first stop reset the wave bitmap");
  await wave.dispose();
  assert.equal(await extract.getAttribute("data-locked"), "true");
  await page.mouse.up();
  assert.equal(await extract.locator("input").inputValue(), "2");
  assert.equal(await chat.getAttribute("data-max"), "true");
  assert.equal(await extract.getAttribute("data-max"), "false");
  // A stationary wave still has to change color when the selected level changes.
  const particles = () => chat.locator("canvas").evaluate(canvas => {
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    let warmth = 0, opacity = 0;
    for (let i = 0; i < data.length; i += 4) {
      warmth += (data[i] - data[i + 2]) * data[i + 3];
      opacity += data[i + 3];
    }
    return { warmth, opacity };
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await chat.locator("input").press("ArrowLeft");
  const blue = await particles();
  await chat.locator("input").press("End");
  const gold = await particles();
  assert.ok(blue.warmth < 0 && gold.warmth > 0, "Particles should follow the fill from blue to gold");
  assert.equal(blue.opacity, gold.opacity, "Reduced motion should keep the same dot pattern");
  await page.emulateMedia({ reducedMotion: null });
  await page.mouse.move(8, 8);
  await menu.screenshot({ path: path.join(output, "01-effort.png"), animations: "disabled" });
  assert.ok(await menu.evaluate(el => el.scrollWidth === el.clientWidth), "The thumb widened the menu");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
}

export async function walk(respond = fixtureReply, output = path.join(REPO_ROOT, "target", "organizer-e2e")) {
  fs.mkdirSync(output, { recursive: true });
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ks-notes-")));
  const vault = path.join(root, "Book club");
  const folder = path.join(vault, "Inbox");
  fs.mkdirSync(vault);
  const browser = await chromium.launch({ args: ["--disable-webgl"] });
  let app, page, nextOutcome, calls = 0, verified = 0;
  const requests = [], results = [];
  const checked = new Set();
  // Inspect the live state before the second note can complete, even on a
  // fast mock provider. The first note should already show both destinations.
  const secondReply = Promise.withResolvers();
  const extracts = () => requests.filter(r => !r.pairs);
  const top = () => page.locator("#top-organizer-status");
  async function start() {
    app = await boot(browser, root, output, undefined, { modelPackage: modelPackage() });
    page = app.page;
    await bindModel(page, async (body, scope) => {
      assert.ok(scope.organizer_token);
      if (respond === fixtureReply && calls === 0) assert.equal(body.reasoning_effort, "medium");
      assert.equal(body.tools.length, 1);
      const name = body.tools[0].function.name;
      assert.equal(name, "keystave_organize_source");
      calls++;
      const { pairs } = JSON.parse(body.messages[1].content);
      const badge = await top().textContent();
      if (respond === fixtureReply && calls === 2) await secondReply.promise;
      if (respond === fixtureReply && pairs && checked.size === 0) {
        await page.screenshot({ path: path.join(output, "03-checking.png"), animations: "disabled" });
      }
      if (nextOutcome) {
        const outcome = nextOutcome;
        nextOutcome = undefined;
        requests.push({ body, badge, status: outcome.status });
        return { outcome };
      }
      const args = await respond(body, calls);
      requests.push({ body, badge, pairs, args });
      const events = openAiSseChunks({ toolCalls: [{ id: "call_" + calls, name, args }] })
        .map(x => x.replace(/^data: /, "").trim());
      return { events };
    });
    await app.load();
  }
  const readNotes = () => fs.readdirSync(folder).filter(f => f.endsWith(".md")).map(name => ({
    name, text: fs.readFileSync(path.join(folder, name), "utf8"),
  }));
  async function wait(check, description, timeout = 25_000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (await check()) return;
      if (app.errors.length) break;
      await delay(120);
    }
    throw new Error(description + " " + JSON.stringify(app.errors));
  }
  const snap = () => app.host.dispatch("snapshot_state", {});
  const cases = path.join(vault, ".keystave/cases");
  const caseFiles = () => fs.readdirSync(cases).filter(file => file.endsWith(".md")).sort();
  const index = () => caseFiles().map(file => fs.readFileSync(path.join(cases, file), "utf8")).join("\n");
  const queue = () => JSON.parse(fs.readFileSync(path.join(vault, ".keystave/organizer-queue.json"), "utf8"));
  async function settled(n, linkCalls) {
    await wait(() => {
      if (extracts().length < n) return false;
      const q = queue();
      const plan = q.linking.plan;
      return !q.claim && plan?.pending.length === 0 && (!plan.vectors || plan.vectors[0] === plan.vectors[1]);
    }, "No completed job " + n,
      respond === fixtureReply ? 30_000 : 110_000);
    await delay(350);
    assert.deepEqual(app.errors, []);
    assert.equal(extracts().length, n);
    assert.equal(calls, requests.length);
    if (respond === fixtureReply) assert.equal(calls, n + linkCalls);
    for (const request of requests.slice(verified)) {
      assert.match(request.badge, request.pairs ? /检查关联|Checking links/ : /提炼要点|Extracting/);
      if (request.pairs) {
        const input = JSON.parse(request.body.messages[1].content);
        assert.deepEqual(Object.keys(input).sort(), ["pairs", "points"]);
        assert.ok(input.pairs.length > 0);
        for (const pair of input.pairs) {
          // Labels belong to just this batch. Compare the two pieces of
          // evidence independently of their temporary labels and ordering.
          const revision = JSON.stringify(pair.map(id => {
            const point = input.points.find(n => n.id === id);
            return JSON.stringify([point.kind, point.content, point.sources.map(s => s.split("#L")[0])]);
          }).toSorted());
          assert.ok(!checked.has(revision), "Repeated model review of an unchanged candidate pair");
          checked.add(revision);
        }
      }
    }
    verified = requests.length;
  }
  async function checkpoint(name) {
    const s = await snap();
    const nodes = s.scene.nodes.filter(n => n.node_id.includes("-org-"));
    const edges = s.scene.edges.filter(e => JSON.stringify(e).includes("-org-"));
    const md = name === "01-offline" ? "" : index();
    results.push({ name, notes: readNotes(), nodes, edges, md, calls,
      status: await page.locator("#organizer-settings").textContent() });
    await page.screenshot({ path: path.join(output, name + ".png"), animations: "disabled" });
    console.log(name, nodes.length, "nodes", edges.length, "edges", calls, "requests");
    return { nodes, edges, md };
  }
  async function record(note) {
    await page.locator("#capture-input").fill(note);
    await page.locator("#capture-input").press("Enter");
    await page.waitForFunction(() => document.querySelector("#capture-input")?.value === "");
    const entry = readNotes().find(n => n.text === note);
    assert.ok(entry, "Note not saved verbatim");
    return entry.name;
  }
  try {
    await start();
    await page.locator("#onboarding-skip-btn").click();
    await openFolder(app, vault, "empty_dir", true);
    await submit(app, vault);
    // Refresh the stdio client's scope after opening the project in Chromium.
    // Skipping setup must neither download the package nor enable the plugin.
    await app.host.ipc("snapshot_state");
    const sharedModels = path.join(root, "ks-home", "models");
    assert.ok(!fs.existsSync(sharedModels));
    await page.locator("#capture-mode-note").click();
    await record(plan);
    fs.writeFileSync(path.join(vault, "outside.md"), "NEVER_SEND_OUTSIDE_FOLDER");
    await checkpoint("01-offline");
    assert.equal(calls, 0);
    await page.locator("#capture-mode-chat").click();
    await page.locator("#agent-quick-model-input").fill(respond === fixtureReply ? "gpt-5.2" : "test-organizer");
    await page.locator("#agent-quick-enable-btn").click();
    await page.locator('#agent-panel-view[data-byok-ready="true"]').waitFor();
    if (respond === fixtureReply) await chooseEffort(page, output);
    await page.locator("#capture-mode-note").click();
    await top().click();
    const initialCases = new Map(caseFiles().map(f => [f, fs.readFileSync(path.join(cases, f), "utf8")]));
    if (respond === fixtureReply) {
      assert.match(await page.locator("#organizer-effort").innerText(), /中|Med/);
      await page.locator("#extraction-manual").click();
      assert.match(await page.locator("#organizer-effort").innerText(), /中|Med/);
      await page.locator('#organizer-dialog input[value^="sources/Inbox/"]').first().check();
      await page.locator("#organizer-dialog").screenshot({ path: path.join(output, "01-manual.png"), animations: "disabled" });
      await page.locator("#extraction-preview").click();
      await page.locator("#extraction-send").waitFor();
      assert.equal(calls, 0);
      await page.locator("#extraction-auto").click();
    }
    await page.locator('#organizer-dialog [data-embedding-action="import"]').click();
    await page.locator('#organizer-dialog [data-embedding-model-state="ready"]').waitFor();
    assert.equal((await app.host.ipc("semantic_recall_status")).result.enabled, false);
    assert.equal(fs.existsSync(path.join(root, "ks-home", "model-download-consent")), false);
    const inbox = page.locator('.ks-folder-tree input[value="Inbox"]');
    assert.ok(await inbox.isChecked());
    await inbox.uncheck();
    assert.ok(await page.locator("#organizer-next").isDisabled());
    await page.locator("#organizer-all").check();
    await page.locator("#organizer-next").click();
    assert.match(await page.locator("#organizer-apply").innerText(), /整个项目|entire project/i);
    await page.locator("#organizer-back").click();
    await page.locator("#organizer-one").check();
    assert.ok(await page.locator("#organizer-next").isDisabled());
    await inbox.check();
    await page.locator("#organizer-next").click();
    const consent = await page.locator("#organizer-dialog").innerText();
    assert.doesNotMatch(consent, /向量|vector/i);
    assert.match(consent, /E5/);
    assert.doesNotMatch(consent, /Hugging Face|MiB/);
    await app.capture("01-consent");
    assert.equal(calls, 0);
    await page.locator("#organizer-apply").click();
    await settled(1, 0);
    const initial = await checkpoint("02-organized");
    assert.ok(initial.nodes.length >= 2 && initial.edges.length >= 1);
    if (respond === fixtureReply) {
      assert.equal(new Set(initial.nodes.map(n => n.case_id)).size, 2);
      assert.equal(caseFiles().length, initialCases.size + 2);
      assert.deepEqual(queue().last.topics.toSorted(), ["人员排班", "读书会安排"].sort());
    }
    const second = await record(bus);
    if (respond === fixtureReply) {
      try {
        await top().click();
        const active = page.locator('[data-slot="extraction-active"]').filter({ hasText: second });
        await active.filter({ hasText: /已用时 (?!00:00)/ }).waitFor();
        assert.match(await active.innerText(), /等待模型响应/);
        const progress = page.locator("#organizer-progress");
        assert.match(await progress.innerText(), /1 \/ 2/);
        const recent = await progress.locator('[data-slot="extraction-last"]').innerText();
        assert.ok(recent.includes("人员排班") && recent.includes("读书会安排"));
        await page.locator("#organizer-dialog").screenshot({ path: path.join(output, "02-extracting.png"), animations: "disabled" });
        // Selecting both the finished and the live note must not interrupt the
        // relay, create a second stream or count either note twice.
        const token = queue().claim.token;
        await page.locator("#extraction-manual").click();
        const choices = page.locator('#organizer-dialog input[value^="sources/Inbox/"]');
        assert.equal(await choices.count(), 2);
        for (const choice of await choices.all()) await choice.check();
        assert.match(await progress.innerText(), /1 \/ 2/);
        await page.locator("#extraction-preview").click();
        await page.locator("#extraction-send").click();
        await page.locator('#extraction-auto[aria-selected="true"]').waitFor();
        await active.waitFor();
        assert.match(await progress.innerText(), /1 \/ 2/);
        assert.equal(queue().claim.token, token);
        assert.equal(calls, 2);
        await page.keyboard.press("Escape");
      } finally {
        secondReply.resolve();
      }
    }
    await settled(2, 1);
    const linked = await checkpoint("03-connected");
    assert.equal(fs.existsSync(sharedModels), true);
    assert.deepEqual(queue().linking.plan.vectors, [linked.nodes.length, linked.nodes.length]);
    assert.ok(linked.nodes.length > initial.nodes.length);
    const ids = initial.nodes.map(n => n.node_id);
    assert.ok(linked.edges.some(e => ids.filter(id => JSON.stringify(e).includes(id)).length === 1),
      "No cross-note association");
    if (respond === fixtureReply) {
      assert.equal(linked.edges.length, 3);
      assert.equal(caseFiles().length, initialCases.size + 3);
      for (const [f, before] of initialCases) assert.equal(fs.readFileSync(path.join(cases, f), "utf8"), before);
      assert.ok(!caseFiles().includes("organized-notes.md"));
      assert.deepEqual(JSON.parse(extracts()[1].body.messages[1].content).topics.sort(), ["人员排班", "读书会安排"].sort());
      await top().click();
      const progress = page.locator('#organizer-progress[data-phase="idle"]');
      await progress.waitFor();
      assert.equal(await page.locator("#organizer-apply").count(), 0);
      assert.equal(await progress.locator("progress").count(), 0);
      assert.match(await progress.innerText(), /2/);
      assert.match(await page.locator("#organizer-links").innerText(), /1/);
      assert.equal(await page.locator(".ks-org-source").count(), 2);
      await app.capture("03-progress");
      const viewport = page.viewportSize();
      await page.setViewportSize({ width: 480, height: 360 });
      const body = page.locator(".ks-organizer-body");
      await page.locator("#organizer-links").scrollIntoViewIfNeeded();
      assert.ok(await body.evaluate(el => el.scrollWidth === el.clientWidth), "Recent links widened the extraction dialog body");
      assert.ok(await body.evaluate(el => el.scrollTop > 0), "Extraction actions should remain reachable in a short window");
      await page.locator("#organizer-links").click();
      await page.locator(".ks-org-topic").first().waitFor();
      assert.ok(await body.evaluate(el => el.scrollWidth === el.clientWidth), "Topic list widened the extraction dialog body");
      await page.setViewportSize(viewport);
      await page.keyboard.press("Escape");
      assert.equal(calls, 3);
    }
    // User edits a note inside CodeMirror, without asking the agent to act.
    await page.locator(".ks-capture-entry").first().click();
    const editor = page.locator('#cm6-editor-host .cm-content');
    // The drawer can become visible before CodeMirror has loaded the note.
    await editor.filter({ hasText: bus }).click();
    await editor.press("ControlOrMeta+a");
    await wait(async () => await editor.evaluate(el => el.ownerDocument.getSelection()?.toString()) === bus, "Note selection missing");
    await page.keyboard.insertText(earlier);
    await wait(() => readNotes().some(n => n.text === earlier), "Editor save missing");
    await settled(3, 2);
    const revised = await checkpoint("04-user-edit");
    assert.ok(revised.md.includes("20:30"));
    assert.ok(!revised.md.includes("21:00"));
    assert.deepEqual(revised.nodes.map(n => n.node_id).sort(), linked.nodes.map(n => n.node_id).sort());
    if (respond === fixtureReply) assert.equal(revised.edges.length, linked.edges.length);
    await page.locator("#stage-toggle-agent").click();
    await page.locator("#capture-mode-note").click();
    // An external editor or agent atomically replaces the Markdown.
    const file = path.join(folder, second);
    fs.writeFileSync(file + ".tmp", correction);
    fs.renameSync(file + ".tmp", file);
    await settled(4, 3);
    const corrected = await checkpoint("05-external-edit");
    assert.ok(corrected.md.includes("19:30") && corrected.md.includes("#L2"));
    assert.ok(!corrected.md.includes("20:30") && !corrected.md.includes("21:00"));
    assert.deepEqual(corrected.nodes.map(n => n.node_id).sort(), linked.nodes.map(n => n.node_id).sort());
    if (respond === fixtureReply) assert.equal(corrected.edges.length, linked.edges.length);
    assert.equal(readNotes().find(n => n.name === second).text, correction);
    assert.ok(Object.values(queue().files).some(task => task.review?.length));
    assert.ok(!JSON.stringify(requests).includes("NEVER_SEND_OUTSIDE_FOLDER"));
    // Review uses existing canvas and chat controls, without an implicit turn.
    const reviewedCalls = calls;
    await page.locator(".ks-capture-review").click();
    await app.capture("05-review");
    await page.locator("#organizer-back").click();
    await page.locator("#organizer-edit").click();
    await page.locator("#organizer-all").click();
    await page.locator("#organizer-back").click();
    assert.equal(await page.locator("#organizer-one").count(), 0);
    await page.locator("#organizer-review").click();
    await page.locator(".ks-review-chat").first().click();
    const draft = await page.locator("#agent-composer-input").inputValue();
    assert.ok(ids.some(id => draft.includes(id)), "Review left out the earlier decision");
    assert.ok(corrected.nodes.some(n => !ids.includes(n.node_id) && draft.includes(n.node_id)));
    assert.equal(calls, reviewedCalls);
    await page.locator("#organizer-settings").click();
    await page.locator("#organizer-review").click();
    await page.locator(".ks-review-canvas").first().click();
    await page.locator('.unified-main-stage[data-stage-mode="canvas"]').waitFor();
    await delay(450);
    await checkpoint("06-canvas");
    await top().click();
    await page.locator("#organizer-progress").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(calls, reviewedCalls);
    await app.close();
    // A rename while closed must not create a second set of points.
    fs.renameSync(file, path.join(folder, "transport.md"));
    await start();
    await page.locator("#stage-toggle-agent").click();
    await page.locator("#capture-mode-note").click();
    await settled(5, 3);
    const restarted = await checkpoint("07-reopened");
    assert.ok(restarted.md.includes("sources/Inbox/transport.md#L2"));
    assert.deepEqual(restarted.nodes.map(n => n.node_id).sort(), linked.nodes.map(n => n.node_id).sort());
    if (respond === fixtureReply) assert.equal(restarted.edges.length, linked.edges.length);
    assert.equal(readNotes().length, 2);
    await page.locator("#organizer-settings").click();
    await page.locator("#organizer-review").click();
    await page.locator(".ks-review-done").first().click();
    await wait(() => !queue().files["sources/Inbox/transport.md"].review.length, "Review not acknowledged");
    await page.keyboard.press("Escape");
    assert.equal(index(), restarted.md);
    fs.renameSync(path.join(folder, "transport.md"), path.join(root, "removed.md"));
    await wait(() => queue().files["sources/Inbox/transport.md"]?.blocked === "missing", "Missing source not reported");
    const before = await checkpoint("08-missing");
    assert.equal(index(), restarted.md);
    assert.equal(extracts().length, 5);
    assert.equal(calls, reviewedCalls + 1);
    assert.deepEqual(app.errors, []);
    // Only the offline fixture should send a large synthetic document or
    // exercise a simulated provider rejection.
    if (respond !== fixtureReply) return;
    const lines = [
      "三位志愿者可以在周六提前到场。",
      ...Array.from({ length: 2_000 }, (_, i) => `登记记录 ${i + 1} ` + "签到资料已经核对。".repeat(16)),
      "因此读书会决定在周六提前开放签到。",
    ];
    const note = lines.join("\n");
    assert.ok(note.length > 256_000);
    nextOutcome = { status: 400, body: { error: { code: "context_length_exceeded", message: "PRIVATE_ECHO" } } };
    const name = await record(note);
    const sourcePath = "sources/Inbox/" + name;
    function verifyLongNote() {
      const { body } = extracts().at(-1);
      const input = JSON.parse(body.messages[1].content);
      assert.equal(input.path, sourcePath);
      assert.equal(input.source.length, lines.length);
      assert.ok(input.source.every(([number, text], i) => number === i + 1 && text === lines[i]),
        "Numbered source was truncated or changed");
      assert.ok(!JSON.stringify(body).includes("NEVER_SEND_OUTSIDE_FOLDER"));
      const notes = readNotes();
      assert.equal(notes.length, 2);
      assert.ok(notes.find(n => n.name === name)?.text === note, "Recorded note changed");
      const progress = queue();
      assert.ok(!JSON.stringify(progress).includes("PRIVATE_ECHO"));
      return progress.files[sourcePath];
    }
    await settled(6, 3);
    const failed = verifyLongNote();
    assert.deepEqual(failed.review, ["context"]);
    assert.equal(failed.due, null);
    assert.equal(failed.failures, 1);
    await page.locator("#organizer-settings").click();
    await page.locator("#organizer-review").click();
    const row = page.locator(".ks-review-row").filter({ hasText: sourcePath });
    if (await row.count()) {
      await app.capture("09-review-list");
      await row.first().click();
    }
    const item = page.locator(".ks-review-item").filter({ hasText: sourcePath });
    await item.waitFor();
    assert.match(await item.innerText(), /上下文|context window/i);
    assert.ok(!(await page.locator("#organizer-dialog").innerText()).includes("PRIVATE_ECHO"));
    const rejected = await checkpoint("09-context");
    assert.equal(rejected.md, before.md);
    assert.deepEqual(rejected.nodes.map(n => n.node_id).sort(), before.nodes.map(n => n.node_id).sort());
    assert.equal(rejected.edges.length, before.edges.length);
    assert.equal(calls, 9);
    await page.locator("#organizer-retry").click();
    await settled(7, 4);
    const done = verifyLongNote();
    assert.deepEqual(done.review, []);
    assert.equal(done.due, null);
    assert.equal(done.failures, 0);
    assert.equal(done.completed, done.digest);
    const retried = await checkpoint("10-retried");
    assert.equal(retried.nodes.length, before.nodes.length + 2);
    assert.equal(retried.edges.length, before.edges.length + 1);
    const last = sourcePath + "#L" + lines.length;
    assert.ok(retried.md.includes(last));
    assert.ok(retried.nodes.some(n => n.content === lines.at(-1) && n.sources?.includes(last)));
    // Each two-point note contributes four distinct pairs with the first
    // note. One compact review per revision, excluding missing evidence.
    assert.equal(checked.size, 4 * 4);
    const batch = JSON.parse(requests.at(-1).body.messages[1].content);
    assert.deepEqual(batch.points.map(p => p.content).sort(),
      [lines[0], lines.at(-1), ...plan.split("\n")].sort());
    assert.deepEqual(requests.at(-1).args.decisions.map(d => d.relation), Array(4).fill("none"));
    // A completed negative decision must survive an idle restart too.
    await app.close();
    await start();
    await wait(() => app.calls.filter(name => name === "organizer").length >= 2, "No organizer poll after restart");
    await settled(7, 4);
    assert.equal(index(), retried.md);
    await page.locator("#stage-toggle-agent").click();
    await page.locator("#capture-mode-note").click();
    await page.locator("#capture-destination").click();
    await page.locator("#capture-rename").click();
    await page.locator("#capture-folder-input").fill("灵感");
    await page.locator("#capture-rename-confirm").click();
    assert.ok(fs.existsSync(folder));
    await page.locator("#capture-rename-confirm").click();
    await page.locator("#capture-rename").filter({hasText:"灵感"}).waitFor();
    await page.locator("#capture-use").click();
    assert.ok(!fs.existsSync(folder));
    assert.ok(index().includes("sources/灵感/"));
    await settled(7, 4);
    assert.ok(Object.keys(queue().files).every(p => p.startsWith("sources/灵感/")));
    const beforeExcludedCapture = calls;
    await page.locator("#capture-destination").click();
    await page.locator("#capture-create").click();
    await page.locator("#capture-folder-input").fill("草稿/个人/未整理");
    await page.locator("#capture-rename-confirm").click();
    await page.locator("#capture-include").waitFor();
    const dir = path.join(vault, "草稿/个人/未整理");
    assert.ok(!fs.existsSync(dir));
    const raw = "  私人草稿，不在整理范围内。\n";
    await page.locator("#capture-input").fill(raw);
    await page.locator("#capture-save").click();
    await page.waitForFunction(() => document.querySelector("#capture-input")?.value === "");
    assert.equal(fs.readFileSync(path.join(dir,fs.readdirSync(dir)[0]),"utf8"),raw);
    await page.locator("#capture-include").click();
    await page.locator("#organizer-selected").click();
    assert.equal(await page.locator(".ks-folder-tree input:checked").count(),2);
    await page.locator("#organizer-next").click();
    await app.capture("11-include");
    await page.keyboard.press("Escape");
    await delay(1800);
    assert.equal(calls, beforeExcludedCapture);
    assert.deepEqual(app.errors,[]);
    assert.equal(fs.existsSync(sharedModels), true);
    console.log("11-renamed, excluded capture preserved, no additional requests");

    // A one-time selection works with Auto-extract off, even when every write
    // needs review. Use a text file outside the folder grant.
    await app.host.ipc("organizer", { action: "pause" });
    await app.host.ipc("set_agent_permission", { level: "confirm_writes" });
    const once = "sources/weekend.txt";
    fs.writeFileSync(path.join(vault, "weekend.txt"), "周日活动在 16:00 前结束，因为展馆在 16:30 闭馆。");
    await app.load();
    await top().click();
    await page.locator("#extraction-manual").click();
    await page.locator('#organizer-dialog input[value="sources/weekend.txt"]').check();
    await page.locator("#extraction-preview").click();
    const original = index();
    await page.locator("#extraction-send").click();
    const approval = page.locator("#manual-extraction-approval");
    await approval.waitFor();
    assert.equal(index(), original);
    const previewText = await approval.innerText();
    assert.ok(previewText.includes(once));
    assert.equal(previewText.match(/公共交通/g)?.length, 1);
    assert.ok(previewText.includes("原因 #1"));
    await approval.screenshot({ path: path.join(output, "12-approval.png"), animations: "disabled" });
    await approval.getByRole("button", { name: "允许", exact: true }).click();
    await page.locator('#organizer-progress[data-phase="idle"]').waitFor();
    assert.ok(index().includes(once + "#L1"));
    const status = (await app.host.ipc("organizer", { action: "status" })).result;
    assert.equal(status.manual, 0);
    assert.equal(status.enabled, false);
    assert.equal(calls, beforeExcludedCapture + 1);
    assert.deepEqual(app.errors, []);
    console.log("12-manual, one confirmed write with Auto-extract off");
  } catch (e) {
    console.error("Failure", app?.errors, app?.calls.slice(-15), calls);
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
    throw e;
  } finally {
    fs.writeFileSync(path.join(output, "evidence.json"), JSON.stringify({ results, requests }, null, 2));
    await app?.close();
    await browser.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) await walk();
