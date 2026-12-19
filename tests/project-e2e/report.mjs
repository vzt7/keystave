import fs from "node:fs";
import path from "node:path";

const escape = text => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");

function figure(file, label) {
  const url = encodeURIComponent(file) + ".png";
  return `<figure><a href="${url}"><img loading="lazy" width="1440" height="900" src="${url}" alt="${label}"></a>
    <figcaption>${label}</figcaption></figure>`;
}

function section(entry, run) {
  const { name, id, mode, sample, expected } = entry;
  const title = sample ? id : "bookshop";
  const command = run ? `<code>pnpm projects:open ${escape(title)} --run ${escape(run)}</code>` : "";
  const header = `<section id="${escape(title)}"><div class="title"><h2>${escape(name)}</h2>${command}</div>`;
  if (!sample) return `${header}
    <p>导入前只有三份笔记。展开「访谈」，对照读者与店员的时间限制，再打开「夜读会筹备」查看重启后保留的试办时段。</p>
    <div class="pair">${figure("notes-editor", "原始笔记与保存结果")}</div></section>`;
  const stats = [mode, expected.total_cases + " 个卷宗", expected.source_files + " 份原文",
    expected.total_principles + " 条原则", expected.total_edges + " 条边",
    expected.falsified_nodes + " 个已证伪", expected.stale_nodes + " 个待复核"];
  return `${header}<p class="stats">${stats.map(escape).join("　·　")}</p>
    <p>在「时间流」找到 <b>#${escape(sample.node_id)}</b>，点开来源，核对高亮中的「${escape(sample.excerpt)}」，再返回卷宗。</p>
    ${entry.pending ? `<p>手动提炼练习　<code>${escape(entry.pending)}</code></p>` : ""}
    <div class="pair">${figure(id + "-canvas", "画布与文档树")}${figure(id + "-source", "节点与引用原文")}</div>
  </section>`;
}

export function report(output, entries, keep) {
  const run = keep ? path.basename(path.dirname(output)) : null;
  const ordered = [...entries].sort((a, b) => rank(a) - rank(b));
  function rank(entry) {
    if (entry.id === "proj-stress-mesh") return 3;
    return entry.id.startsWith("proj-") ? 0 : entry.sample ? 2 : 1;
  }
  const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Keystave · 导入回归</title>
<style>
:root{color-scheme:dark}body{background:#101115;color:#e8ebf0;font:15px/1.6 system-ui,sans-serif;max-width:1480px;margin:auto;padding:3vw 4vw}
header,section{padding:24px 0;border-bottom:1px solid #32343b}h1,h2,p,figure{margin:0 0 12px}h1{font-size:32px}h2{font-size:22px}
nav,.title{display:flex;gap:8px 14px;flex-wrap:wrap;align-items:baseline}nav a,code{font-size:13px;color:#a1d5f7;overflow-wrap:anywhere}
.title{justify-content:space-between}.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,460px),1fr));gap:16px;margin-top:18px}
img{width:100%;height:auto;border:1px solid #3a3d43;border-radius:8px;display:block}a:hover img{border-color:#a1d5f7}
figcaption,.stats{font-size:13px;color:#b8bbc6}figcaption{margin-top:6px}strong{color:#86d9b2}b{color:#a1d5f7}
</style>
<header><strong>KEYSTAVE　/　${entries.length} 个项目导入通过　·　重启与切换通过</strong>
<h1>模板导入与使用回归</h1>
<p>Chromium 2D · 1440 × 900　点击截图可查看原图。统计来自完整项目，画布按当前可见节点布局。</p>
${keep ? "<p>在仓库根目录运行下方命令打开对应项目，左上角可切换到其他样例。手动修改会保留在本批副本中。</p>" : ""}
<nav>${ordered.map(e => `<a href="#${escape(e.sample ? e.id : "bookshop")}">${escape(e.name)}</a>`).join("")}</nav></header>
${ordered.map(entry => section(entry, run)).join("\n")}
</html>`;
  fs.writeFileSync(path.join(output, "index.html"), html);
  fs.writeFileSync(path.join(output, "results.json"), JSON.stringify({ restart: true, entries }, null, 2) + "\n");
}
