/**
 * Every `.gsim_sch` under `tests/fixtures/gsim_sch/` validates against the
 * format's schema (#504).
 *
 * Only `comprehensive.gsim_sch` used to be checked. `grouped_subsystem.gsim_sch`
 * failed with 16 errors for months: its hierarchy ports carried the paradigm
 * `signal-flow` and its grounds `physical-network`, the values gsim-core's
 * catalogue gave them before gsim-core#268, where the schema requires
 * `hierarchy` and `routing`. A fixture that does not meet the format tests
 * something no saved file can be, so each one is held to it here.
 */

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import Ajv from "ajv/dist/2020";
import { describe, expect, it } from "vitest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = resolve(__dirname, "../../../../tests/fixtures/gsim_sch");
const SCHEMA = resolve(
  __dirname,
  "../../../../packages/schemas/definitions/model/gsim_sch.schema.json",
);

const validate = new Ajv({ strict: false, allErrors: true }).compile(
  JSON.parse(readFileSync(SCHEMA, "utf-8")),
);

const fixtures = readdirSync(FIXTURES)
  .filter((name) => name.endsWith(".gsim_sch"))
  .sort();

describe("every .gsim_sch fixture meets the schema (#504)", () => {
  it("finds the fixtures", () => {
    expect(fixtures).toContain("grouped_subsystem.gsim_sch");
    expect(fixtures).toContain("comprehensive.gsim_sch");
  });

  it.each(fixtures)("%s validates", (name) => {
    const doc = JSON.parse(readFileSync(join(FIXTURES, name), "utf-8"));
    const ok = validate(doc);
    const errors = (validate.errors ?? [])
      .slice(0, 8)
      .map((e) => `${e.instancePath} ${e.message} ${JSON.stringify(e.params)}`);
    expect(errors).toEqual([]);
    expect(ok).toBe(true);
  });
});
