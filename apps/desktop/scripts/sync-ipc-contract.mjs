// Run with Node 24. Cargo consumes the checked-in output without a Node dependency.
import { readFileSync, writeFileSync } from "node:fs";
import { IPC_CONTRACT } from "../src/workbench/core/ipcContracts.ts";

const rust = {
  string: "String", nullable: "String", dimension: "String", relation: "String", scope: "String",
  uint: "usize", float: "f32", boolean: "bool", strings: "Vec<String>", paths: "Vec<PathBuf>",
  theme: "CanvasThemeDraft", themeName: "CanvasThemeName", node: "UpsertNodeInput", nodes: "Vec<UpsertNodeInput>",
  object: "Value", settings: "keystave_core::SemanticConfigOverride",
};

const lines = [
  "// Generated from ipcContracts.ts by pnpm --filter @keystave/desktop sync:ipc.",
  "ipc_contract! {",
];
for (const [command, { access, params, result, changes }] of Object.entries(IPC_CONTRACT)) {
  const name = command.split("_").map(s => s[0].toUpperCase() + s.slice(1)).join("") + "Payload";
  const fields = Object.entries(params).map(([field, kind]) => {
    const [key, alias] = field.split("|");
    const attr = alias ? `#[serde(alias = "${alias}")] ` : "";
    const ty = rust[kind.replace(/^\?/, "")];
    if (!ty) throw new Error(`Unknown IPC field type ${command}.${key}: ${kind}`);
    return `${attr}${key}: ${kind.startsWith("?") ? `Option<${ty}>` : ty}`;
  });
  const payload = fields.length ? ` ${name} {\n        ${fields.join(",\n        ")},\n    }` : "";
  lines.push(`    ${access} ${command}${payload} => ${result} [${changes.join(", ")}];`);
}
lines.push("}", "");
const output = new URL("../src-tauri/src/ipc_contract.generated.rs", import.meta.url);
const expected = lines.join("\n");
if (process.argv.includes("--check")) {
  if (readFileSync(output, "utf8") !== expected) {
    throw new Error("Stale host IPC contract. Run pnpm --filter @keystave/desktop sync:ipc");
  }
} else {
  writeFileSync(output, expected);
}
