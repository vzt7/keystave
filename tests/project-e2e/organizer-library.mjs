// Isolated large-vault check. Use real files, the production queue and
// graph. Deterministic proposals replace the provider, never the graph.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HeadlessWorkbenchHost, REPO_ROOT } from "../agentic-e2e/harness.ts";
import { seedOrganizerModel } from "../agentic-e2e/organizerModel.ts";

const topics = [
  ["产品设计","移动支付","付款页在网络缓慢时可以连续点击。","一笔订单生成了两条扣款记录。"],
  ["研发记录","队列重试","任务超时后会被重新投递。","消费端按请求编号去重后，重复写入消失了。"],
  ["阅读笔记","主动回忆","合上书复述当天读到的论点。","隔周测试时，复述组记住的细节更多。"],
  ["团队协作","异步交接","跨时区的同事下班前留下待办清单。","早班到岗后无需等待对方上线就能继续工作。"],
  ["生活","通勤换乘","地铁末班车改在晚上九点发出。","夜班同事需要在八点四十前离开办公室。"],
  ["社区活动","周五读书会","小组约定周五晚上七点半开始共读。","为了赶上回程末班车，活动要在八点四十前结束。"],
];
const sites = "云杉 青石 松林 溪谷 南湖 榕树 三里 海棠 星河 白塔 山茶 柳岸 银杏".split(" ");
const areas = "北城 西郊 河西 东港 南桥 新城 滨海 中环".split(" ");
const cfg = { provider: "ollama", model: "local-test", base_url: "http://127.0.0.1:11434/v1" };
const output = path.join(REPO_ROOT, "target", "organizer-review");
fs.mkdirSync(output,{recursive:true});
const root = fs.realpathSync(fs.mkdtempSync(path.join(output,"library-")));
seedOrganizerModel(root);
const vault = path.join(root,"城市观察");
const rows = new Map();
for (const [topic, subject, first, second] of topics) {
  for (const area of areas) for (const [index,site] of sites.entries()) {
    const subjectId = area + site + subject;
    for (const [i, text] of [first,second].entries()) {
      const sub = i ? "访谈记录" : "现场观察";
      const dir = path.join(vault,topic,area,subject,"2026 年",index<7?"上半年":"下半年",sub);
      const line = area + site + "站点，" + text;
      fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,site + ".md"),"# " + subjectId + " · " + sub + "\n\n" + line + "\n");
      rows.set(line,{topic,subjectId, link:index<8});
    }
  }
}
assert.equal(rows.size,1248);
console.log(root);
const host = await HeadlessWorkbenchHost.start(null,root);
try {
  await host.ipc("open_or_init_project_directory",{path:vault,name:"城市观察"});
  await host.ipc("configure_byok_provider",cfg);
  const run = async (action,options={}) => (await host.ipc("organizer",{ ...cfg,action,...options })).result;
  await run("configure",{enabled:true,entire:true});
  const start = Date.now();
  const seen = new Set(), checks = new Set();
  const poll = await run("poll",{scan:true});
  assert.equal(poll.progress.total,1248);
  await delay(1100);
  for (;;) {
    const {job,progress} = await run("poll");
    if (!job) {
      if (progress.phase === "scan" && Date.now()-start < 900_000) {
        await delay(100);
        continue;
      }
      assert.equal(progress.phase,"idle");
      assert.equal(progress.extracted,1248);
      console.log(progress);
      break;
    }
    let proposal;
    if (job.phase === "extract") {
      assert(!seen.has(job.path));seen.add(job.path);
      const content = job.content.split("\n")[2];
      const {topic,subjectId} = rows.get(content);
      proposal = {nodes:[{key:"n",kind:"fact",topic,content,line_start:3,line_end:3,concepts:[subjectId,topic],edges:[]}],review:""};
    } else {
      const byId = new Map(job.context.map(p=>[p.id,rows.get(p.content)]));
      proposal = { decisions:job.pairs.map(([from,target])=>{
        const id = [from,target].sort().join(":");
        assert(!checks.has(id));checks.add(id);
        const a=byId.get(from), b=byId.get(target);
        return {from,target,relation:a.link && a.subjectId===b.subjectId?"links":"none"};
      }) };
    }
    await run("apply",{token:job.token,proposal});
    if (job.phase==="extract" && seen.size%50===0 || job.phase==="link" && checks.size%800===0) {
      console.log(Math.round((Date.now()-start)/1000),seen.size,checks.size);
    }
  }
  const {links} = await run("preview");
  assert.equal(links.length,384);
  assert.equal(new Set(links.map(l=>[l.from,l.to].sort().join(":"))).size,links.length);
  assert.equal((await run("poll",{scan:true})).job,undefined);
  console.log({notes:seen.size,checked:checks.size,links:links.length,root});
} finally {
  await host.close();
}
const { reviewLibrary } = await import("./organizer-review.mjs");
await reviewLibrary(root,output);
