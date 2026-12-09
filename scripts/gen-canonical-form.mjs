#!/usr/bin/env node
/**
 * The canonical key order of a `.gsim_sch`, read out of the schema that declares it.
 *
 * `docs/specs/gsim-sch-format.md` §17.4 has required a canonical key order since v2 was written,
 * and listed it in prose for six of the format's thirty-odd object types. Three writers
 * implemented that prose three ways (#272): the editor sorted every key alphabetically, the
 * engine emitted `serde`'s struct field order, and `examples/_builder.py` inherited the engine's.
 * A prose list that stops at six types is not a contract; a machine-readable table generated from
 * the schema is.
 *
 * So this script emits one table, from one source — `gsim_sch.schema.json`'s declared property
 * order — in two forms:
 *
 *   * `docs/contract/gsim-sch-canonical-form/key-order.json`, the contract. `examples/_builder.py`
 *     reads it, and `gsim-core` copies it byte for byte (gsim-core#168) the way this repository
 *     copies gsim-core's L4 diagnostics fixtures.
 *   * `apps/frontend/src/generated/canonical-form.ts`, the same table as a module, because the
 *     webview cannot read a file from `docs/` at runtime.
 *
 * Follows the convention of `apps/frontend/scripts/gen-validators.mjs`: output is committed, and
 * `--check` fails when it has drifted from the schema. Wired into `pretest`/`pretypecheck`/
 * `prebuild` so it cannot go stale.
 *
 * Run:
 *   node scripts/gen-canonical-form.mjs
 *   node scripts/gen-canonical-form.mjs --check
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA = path.join(
  ROOT,
  "packages",
  "schemas",
  "definitions",
  "model",
  "gsim_sch.schema.json",
);
const KEY_ORDER_JSON = path.join(
  ROOT,
  "docs",
  "contract",
  "gsim-sch-canonical-form",
  "key-order.json",
);
const TS_MODULE = path.join(ROOT, "apps", "frontend", "src", "generated", "canonical-form.ts");

const CHECK_MODE = process.argv.includes("--check");

/** The name this table gives the root document object, which the schema itself leaves unnamed. */
const ROOT_DEFINITION = "Document";

function die(message) {
  console.error(`gen-canonical-form: ${message}`);
  process.exit(1);
}

const schema = JSON.parse(readFileSync(SCHEMA, "utf8"));
const defs = schema.$defs ?? schema.definitions ?? {};

/**
 * The definition name of the object a value of `subschema` is, or `undefined`.
 *
 * Only an object with declared properties has a key order, so everything else — a string, a
 * number, an array of integers, a free-form `additionalProperties` map — answers `undefined` and
 * its keys (if it has any) fall to the lexicographic rule.
 *
 * `owner` and `key` name where the subschema was found, and are used to invent a name for an
 * object the schema declares inline rather than in `$defs` (`SweepLin.lin`).
 */
function definitionOf(subschema, owner, key) {
  if (!subschema || typeof subschema !== "object") return undefined;

  if (typeof subschema.$ref === "string") {
    const name = subschema.$ref.split("/").pop();
    if (!(name in defs)) {
      die(`'${owner}.${key}' references '${subschema.$ref}', which is not a $defs entry`);
    }
    if (defs[name].properties) return name;
    // A `$defs` entry that is itself a union of object types -- `Analysis`, `Sweep`, `ICEntry`.
    // It has a name already, so the merged order is recorded under that name rather than under
    // the use site, and every site referencing it gets the same answer.
    const union = unionMembers(defs[name], name);
    if (union !== undefined) {
      mergedDefinitions.set(name, union);
      return name;
    }
    return undefined;
  }

  const union = unionMembers(subschema, `${owner}.${key}`);
  if (union !== undefined) {
    // `Block.subsystem` is `oneOf: [{$ref: SubsystemModel}, {type: null}]`, so one member: no
    // merge, just the member. Two or more is a union declared at the use site.
    if (union.length === 1) return union[0];
    mergedDefinitions.set(`${owner}.${key}`, union);
    return `${owner}.${key}`;
  }
  if (Array.isArray(subschema.oneOf ?? subschema.anyOf)) return undefined;

  if (subschema.type === "array") return definitionOf(subschema.items, owner, key);

  if (subschema.properties) {
    const name = `${owner}.${key}`;
    inlineDefinitions.set(name, subschema);
    return name;
  }

  return undefined;
}

/** Objects the schema declares inline, keyed by the name invented for them above. */
const inlineDefinitions = new Map();
/** Variant unions, keyed by the merged name, valued by the member definition names. */
const mergedDefinitions = new Map();

/**
 * The object-typed branches of a `oneOf`/`anyOf`, or `undefined` when it is not one.
 *
 * A `null` branch (`Block.subsystem`, `Wire.net`, `Wire.label`) and a scalar branch carry no keys
 * and drop out here, which is why a nullable object resolves to the object.
 */
function unionMembers(subschema, site) {
  const branches = subschema.oneOf ?? subschema.anyOf;
  if (!Array.isArray(branches)) return undefined;
  const members = [];
  for (const [index, branch] of branches.entries()) {
    if (branch?.properties) {
      die(
        `'${site}' has a variant declared inline (branch ${index}); give it a $defs name, ` +
          "because the contract names every object type it orders",
      );
    }
    const member = definitionOf(branch, site, `variant${index}`);
    if (member !== undefined) members.push(member);
  }
  return members.length === 0 ? undefined : members;
}

/**
 * One order realising every member's declared order at once.
 *
 * A variant union is one site in a document — `simulation.analyses[]` holds a TRAN or an AC, never
 * both — so any order that keeps each member's own sequence is correct. This is a topological sort
 * of the union of the members' orderings, with first-appearance as the tie-break so the result is
 * deterministic, and an error rather than a guess when two members disagree about two keys.
 */
function mergeOrders(orders, name) {
  const after = new Map();
  const firstSeen = new Map();
  for (const order of orders) {
    for (const [index, key] of order.entries()) {
      if (!firstSeen.has(key)) firstSeen.set(key, firstSeen.size);
      if (!after.has(key)) after.set(key, new Set());
      for (const later of order.slice(index + 1)) after.get(key).add(later);
    }
  }

  const remaining = new Set(after.keys());
  const merged = [];
  while (remaining.size > 0) {
    const ready = [...remaining].filter(
      (key) => ![...remaining].some((other) => other !== key && after.get(other)?.has(key)),
    );
    if (ready.length === 0) {
      die(
        `the variants of '${name}' disagree about key order (a cycle among ${[...remaining].join(", ")}); ` +
          "the schema has to settle it, this script must not guess",
      );
    }
    ready.sort((left, right) => firstSeen.get(left) - firstSeen.get(right));
    merged.push(ready[0]);
    remaining.delete(ready[0]);
  }
  return merged;
}

/** `{keys, children}` for every object definition the format declares, root first. */
function buildObjects() {
  const objects = {};

  const addPlainObject = (name, definition) => {
    const keys = Object.keys(definition.properties);
    const children = {};
    for (const key of keys) {
      const child = definitionOf(definition.properties[key], name, key);
      if (child !== undefined) children[key] = child;
    }
    objects[name] = { keys, children };
  };

  addPlainObject(ROOT_DEFINITION, schema);
  for (const [name, definition] of Object.entries(defs)) {
    if (definition.properties) addPlainObject(name, definition);
  }
  // Inline objects are discovered while resolving the properties above, so this loop runs after.
  for (const [name, definition] of [...inlineDefinitions]) addPlainObject(name, definition);

  for (const [name, members] of [...mergedDefinitions]) {
    const missing = members.filter((member) => !(member in objects));
    if (missing.length > 0)
      die(`variant union '${name}' names ${missing.join(", ")}, which declare no properties`);
    const children = {};
    for (const member of members) {
      for (const [key, child] of Object.entries(objects[member].children)) {
        if (children[key] !== undefined && children[key] !== child) {
          die(
            `variant union '${name}' disagrees about what '${key}' holds: ${children[key]} vs ${child}`,
          );
        }
        children[key] = child;
      }
    }
    objects[name] = {
      keys: mergeOrders(
        members.map((member) => objects[member].keys),
        name,
      ),
      children,
    };
  }

  return Object.fromEntries(
    Object.entries(objects).sort(([left], [right]) =>
      left === ROOT_DEFINITION ? -1 : right === ROOT_DEFINITION ? 1 : left.localeCompare(right),
    ),
  );
}

const objects = buildObjects();

const CONTRACT = {
  $comment:
    "AUTO-GENERATED by scripts/gen-canonical-form.mjs from " +
    "packages/schemas/definitions/model/gsim_sch.schema.json. Do not edit by hand. " +
    "This file is a contract: gsim-core copies it byte for byte (gsim-core#168).",
  format: "gsim_sch",
  schema_version: 2,
  spec: "docs/specs/gsim-sch-format.md#174-canonical-key-ordering-writer",
  rule: {
    declared_keys: "the order the schema declares them in, for the object's own definition",
    undeclared_keys: "lexicographic, after every declared key the object carries",
    absent_keys: "skipped; a writer never materialises a key the document does not have",
    root: ROOT_DEFINITION,
  },
  objects,
};

const TS_BANNER = `\
// AUTO-GENERATED by scripts/gen-canonical-form.mjs
// Do not edit manually - run: node scripts/gen-canonical-form.mjs
// Source: packages/schemas/definitions/model/gsim_sch.schema.json
// Contract: docs/contract/gsim-sch-canonical-form/key-order.json
`;

const tsModule = `${TS_BANNER}
/** One object type of the format: its declared key order, and what its object-valued keys hold. */
export interface CanonicalObject {
  readonly keys: readonly string[];
  readonly children: Readonly<Record<string, string>>;
}

/** The name this table gives the root document object, which the schema leaves unnamed. */
export const ROOT_DEFINITION = ${JSON.stringify(ROOT_DEFINITION)};

/** Every object type the format declares, keyed by its schema definition name. */
export const CANONICAL_OBJECTS: Readonly<Record<string, CanonicalObject>> = ${JSON.stringify(
  objects,
  null,
  2,
)} as const;
`;

const wanted = [
  { path: KEY_ORDER_JSON, text: `${JSON.stringify(CONTRACT, null, 2)}\n` },
  { path: TS_MODULE, text: tsModule },
];

if (CHECK_MODE) {
  const stale = [];
  for (const { path: file, text } of wanted) {
    let found = null;
    try {
      found = readFileSync(file, "utf8");
    } catch {
      found = null;
    }
    if (found !== text) stale.push(path.relative(ROOT, file));
  }
  if (stale.length > 0) {
    console.error(
      "gen-canonical-form: the committed canonical-form table is not what the schema says.\n" +
        stale.map((file) => `  ${file}`).join("\n") +
        "\n\nRun: node scripts/gen-canonical-form.mjs",
    );
    process.exit(1);
  }
  console.log(
    `gen-canonical-form: ${Object.keys(objects).length} object type(s) match the schema's declared order.`,
  );
} else {
  for (const { path: file, text } of wanted) writeFileSync(file, text);
  console.log(
    `gen-canonical-form: wrote ${Object.keys(objects).length} object type(s) to\n` +
      wanted.map(({ path: file }) => `  ${path.relative(ROOT, file)}`).join("\n"),
  );
}
