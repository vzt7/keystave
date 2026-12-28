import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { openAiSseChunks } from "../agentic-e2e/harness.ts";
import { bindModel } from "./organizer.mjs";
import { boot } from "./workbench.mjs";

export async function reviewLibrary(root, output) {
  const browser = await chromium.launch({ args: ["--disable-webgl"] });
  const app = await boot(browser, root, output);
  const { page } = app;
  const dialog = page.locator("#organizer-dialog");
  const click = selector => page.locator(selector).first().click();
  const top = () => click("#top-organizer-status");
  const dismiss = () => click("#organizer-dialog [data-slot=dialog-close]");
  const shot = async (name, modal = true) => {
    await app.capture(name);
    if (modal) {
      await dialog.screenshot({path:path.join(output, name + "-dialog.png"), animations:"disabled"});
      assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1));
    }
    console.log(name);
  };
  const tree = page.locator(".ks-folder-tree");
  const search = page.locator(".ks-folder-search input");
  const folder = name => tree.locator('input[value="' + name + '"]');
  const vault = path.join(root, "城市观察");
  const path1 = "产品设计/北城/移动支付/2026 年/上半年/访谈记录";
  const path2 = "阅读笔记/东港/主动回忆/2026 年/下半年/现场观察";
  // A small number of new pairs can finish in a single relay response.
  // Hold that response until the progress view has been inspected.
  const progressShot = Promise.withResolvers();
  try {
    // A narrower search can surface new neighbors. No previous pair should
    // be submitted again and no unchanged source should be re-extracted.
    const file = path.join(vault, ".keystave", "organizer-queue.json");
    const reviewed = new Set(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).linking.decided));
    const initial = reviewed.size;
    assert.ok(initial >= 384);
    await bindModel(page, async (body, scope) => {
      assert.ok(scope.organizer_token);
      const {pairs, points, source} = JSON.parse(body.messages[1].content);
      const claim = JSON.parse(fs.readFileSync(file, "utf8")).claim.linking;
      const ids = new Map(points.map(p => [p.id, null]));
      assert.equal(claim.pairs.length, pairs.length);
      pairs.forEach(([a, b], i) => {
        const row = claim.pairs[i];
        for (const [label, id] of [[a, row.a], [b, row.b]]) {
          assert.ok(ids.has(label) && (!ids.get(label) || ids.get(label) === id));
          ids.set(label, id);
        }
      });
      assert.equal(source, undefined);
      const decisions = pairs.map(([from, target]) => {
        const id = [ids.get(from), ids.get(target)].sort().join("\0");
        assert.ok(!reviewed.has(id), "Repeated a decision");
        reviewed.add(id);
        return {from, target, relation:"none"};
      });
      const call = {id:"call_" + reviewed.size, name:"keystave_organize_source", args:{decisions}};
      await progressShot.promise;
      return {events:openAiSseChunks({toolCalls:[call]}).map(x => x.replace(/^data: /, "").trim())};
    });
    await app.load();
    await page.locator("#top-organizer-status:enabled").waitFor();
    if (await page.locator("#onboarding-skip-btn").isVisible()) await click("#onboarding-skip-btn");
    await top();
    await page.locator("#organizer-links").waitFor();
    assert.match(await dialog.innerText(), /1,248/);
    assert.match(await dialog.innerText(), /384/);
    await shot("01-overview");
    const first = await page.locator(".ks-org-source").first().innerText();
    await click(".ks-org-next");
    assert.notEqual(await page.locator(".ks-org-source").first().innerText(), first);
    await click("#organizer-links");
    assert.equal(await page.locator(".ks-org-topic").count(), 6);
    await shot("02-topics");
    await page.locator(".ks-org-topic").filter({ hasText: "产品设计" }).first().click();
    await click(".ks-org-next");
    assert.match(await dialog.innerText(), /6–10/);
    await shot("03-page");
    await click("#organizer-page");
    await page.getByRole("option", {name:"第 13 页", exact:true}).click();
    assert.equal(await page.locator(".ks-org-link-row").count(), 4);
    await click(".ks-org-link-row");
    await shot("04-detail");
    await click("#organizer-back");
    assert.match(await dialog.innerText(), /61–64/);
    await click(".ks-org-link-row");
    await click("#organizer-chat");
    await page.locator("#agent-composer-input").waitFor();
    assert.equal((await page.locator("#agent-composer-input").inputValue()).match(/-org-/g)?.length, 2);
    await shot("05-chat",false);
    await top();
    await click(".ks-org-source");
    await page.locator(".cm-content").first().waitFor();
    await shot("06-source",false);
    await top();
    await click("#organizer-canvas");
    await page.locator('.unified-main-stage[data-stage-mode="canvas"]').waitFor();
    await page.getByText("已选 2 项", {exact:true}).first().waitFor();
    await shot("07-canvas",false);
    await top();
    await click("#organizer-edit");
    await click("#organizer-one");
    await folder("Inbox").uncheck();
    await folder("产品设计").check();
    await search.fill("访谈记录");
    assert.equal(await tree.locator("input").count(), 96);
    await folder(path1).uncheck();
    await shot("08-search");
    await tree.locator('button[aria-label*="' + path1 + '"]').click();
    assert.ok(await folder("产品设计").evaluate(el => el.indeterminate));
    await shot("09-tree");
    await search.fill("阅读笔记 东港 下半年 现场观察");
    await folder(path2).check();
    await click("#organizer-selected");
    assert.equal(await tree.locator("input").count(), 3);
    assert.match(await dialog.innerText(), /207/);
    await shot("10-selected");
    await click("#organizer-next");
    await shot("11-consent");
    await dismiss();
    await click("#stage-toggle-agent");
    await click("#capture-mode-note");
    await shot("12-note",false);
    await click("#capture-destination");
    await click("#capture-rename");
    const name = page.locator("#capture-folder-input");
    await name.fill("随手记");
    await shot("13-rename");
    await name.press("Escape");
    await click("#capture-create");
    await name.fill("日常/灵感/临时");
    await shot("14-create");
    await click("#capture-rename-cancel");
    await search.fill("产品设计 北城 上半年 访谈");
    await folder(path1).check();
    await shot("15-pick");
    await click("#capture-use");
    await page.locator("#capture-destination").filter({hasText:path1}).waitFor();
    await click("#capture-destination");
    await click("#capture-rename");
    await name.fill("实地访谈");
    await click("#capture-rename-confirm");
    await shot("16-impact");
    await click("#capture-rename-cancel");
    await click("#capture-create");
    await name.fill("Inbox");
    await click("#capture-rename-confirm");
    assert.equal(fs.readdirSync(path.join(vault, path1)).length,7);
    await page.setViewportSize({width:800,height:520});
    await top();
    await click("#organizer-edit");
    await click("#organizer-one");
    await shot("17-compact");
    await dismiss();
    await page.setViewportSize({width:1440,height:900});
    // Apply the same multi-folder scope we inspected earlier. Wait for the
    // host to finish planning and check the effective grant, not just labels.
    await top();
    await click("#organizer-edit");
    await click("#organizer-one");
    await folder("Inbox").uncheck();
    await folder("产品设计").check();
    await search.fill(path1);
    await folder(path1).uncheck();
    await search.fill(path2);
    await folder(path2).check();
    await click("#organizer-next");
    assert.equal(reviewed.size,initial);
    await click("#organizer-apply");
    await page.locator("#capture-include").waitFor();
    await page.locator("#top-organizer-status").filter({hasText:"检查关联"}).waitFor();
    await top();
    await shot("21-progress");
    await dismiss();
    progressShot.resolve();
    await page.locator("#top-organizer-status").filter({hasText:"提炼就绪"}).waitFor({timeout:60000});
    const readStatus = async () => (await app.host.ipc("organizer",{action:"status"})).result;
    const limited = await readStatus();
    assert.deepEqual(limited.rules, { "产品设计":true, [path1]:false, [path2]:true });
    assert.equal(limited.capture,"Inbox");
    assert.equal(limited.progress.total,207);
    assert.equal(limited.progress.extracted,207);
    console.log("scope change", limited.progress, "new pairs", reviewed.size - initial);
    assert.equal(limited.pending,0);
    assert.equal(limited.progress.links,57);
    assert.equal(limited.review.length,0);
    await shot("18-excluded",false);
    await click("#capture-include");
    await click("#organizer-selected");
    assert.ok(await folder("Inbox").isChecked());
    await shot("19-include");
    await dismiss();
    assert.deepEqual((await readStatus()).rules,limited.rules);
    await top();
    await click("#organizer-edit");
    await click("#organizer-pause");
    await shot("20-pause");
    await click("#organizer-apply");
    await dialog.waitFor({state:"hidden"});
    const paused = await readStatus();
    assert.equal(paused.enabled,false);
    assert.deepEqual(paused.rules,limited.rules);
    assert.equal(paused.capture,"Inbox");
    assert.deepEqual(app.errors,[]);
  } catch (error) {
    console.error("Failure",app.errors,app.calls.slice(-6), (await dialog.allInnerTexts()).join("").slice(0,350));
    await page.screenshot({path:path.join(output,"failed.png")});
    throw error;
  } finally {
    progressShot.resolve();
    await app.close();
    await browser.close();
  }
}
