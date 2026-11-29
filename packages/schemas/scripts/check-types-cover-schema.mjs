#!/usr/bin/env node
/**
 * Refuse a generated TypeScript type that is missing a field the schema has.
 *
 * `codegen:check` already catches a generated file that does not match the **template**. It
 * cannot catch the template itself falling behind the schema, because it compares the template
 * with its own output — and that is the failure that has actually happened, three times in one
 * week:
 *
 * | field | in the schema | in the generated type |
 * |---|---|---|
 * | `Model.code_build` | yes | no, until #261 |
 * | `Block.source`, `Block.build` | yes | no, until #222 |
 * | `CodeDefine.literal` | yes | no, until this check was written |
 *
 * Each one is silent in exactly the same way: the loader accepts a document carrying the field,
 * the editor's own `Model` type says it cannot exist, and the code that should read it either
 * casts around the type or never gets written. Nothing fails; a feature is simply absent.
 *
 * So this compares the two directly: every property of a `$defs` object the template declares
 * as an interface must appear as a field. A field the schema does not have is **allowed** and
 * listed — several are deliberate, and they are named below rather than hidden.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const schemaPath = path.join(root, "definitions", "model", "gsim_sch.schema.json");
const typesPath = path.join(root, "generated", "typescript", "index.ts");

/**
 * Fields a generated type carries that the schema's definition of the same name does not.
 *
 * Each is a type whose name is shared with a `$defs` entry that is **not** a plain object:
 *
 * - `Analysis` is a `oneOf` of four analysis shapes, so its own `properties` is empty while the
 *   generated type is the union's common head (`id`, `type`).
 * - `Model` is generated once and used for both a sheet and a subsystem body; the two extra
 *   fields belong to the schema's `SubsystemModel`, which a sheet never carries.
 */
const KNOWN_EXTRA = new Map([
  ["Analysis", new Set(["id", "type"])],
  ["Model", new Set(["ports", "parent_param_aliases"])],
]);

const schema = JSON.parse(readFileSync(schemaPath, "utf8"));
const types = readFileSync(typesPath, "utf8");

/** `export interface X { … }` → the field names it declares, optional marker stripped. */
function interfaces(source) {
  const found = new Map();
  const pattern = /export interface (\w+) \{([\s\S]*?)\n\}/g;
  let match = pattern.exec(source);
  while (match !== null) {
    const fields = new Set();
    const fieldPattern = /^ {2}(\w+)\??:/gm;
    let field = fieldPattern.exec(match[2]);
    while (field !== null) {
      fields.add(field[1]);
      field = fieldPattern.exec(match[2]);
    }
    found.set(match[1], fields);
    match = pattern.exec(source);
  }
  return found;
}

const declared = interfaces(types);
const defs = schema.$defs ?? {};
const missing = [];
const extra = [];

for (const [name, fields] of declared) {
  const definition = defs[name];
  if (definition === undefined) continue;
  const properties = Object.keys(definition.properties ?? {});
  if (properties.length === 0) continue;
  for (const property of properties) {
    if (!fields.has(property)) missing.push(`${name}.${property}`);
  }
  const allowed = KNOWN_EXTRA.get(name) ?? new Set();
  for (const field of fields) {
    if (!properties.includes(field) && !allowed.has(field)) extra.push(`${name}.${field}`);
  }
}

if (extra.length > 0) {
  console.log(`check-types-cover-schema: ${extra.length} field(s) the schema does not declare:`);
  for (const entry of extra) console.log(`  ${entry}`);
  console.log(
    "  (allowed — a type may say more than the schema; add it to KNOWN_EXTRA to silence)",
  );
}

if (missing.length > 0) {
  console.error(
    `check-types-cover-schema: ${missing.length} schema field(s) are missing from the generated types:`,
  );
  for (const entry of missing) console.error(`  ${entry}`);
  console.error("");
  console.error("A document may carry these and the editor's own types say they cannot exist,");
  console.error("so nothing fails and the feature is simply absent. Add them to the interface in");
  console.error(`  ${path.relative(process.cwd(), path.join(here, "codegen.mjs"))}`);
  console.error("and run `pnpm -F @gensim/schemas codegen`.");
  process.exit(1);
}

const checked = [...declared.keys()].filter((name) => defs[name] !== undefined).length;
console.log(`check-types-cover-schema: OK — ${checked} types carry every field their schema has.`);
