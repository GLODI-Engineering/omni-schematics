/**
 * #418: a From binds only a Goto of its own port-kind, as the compiler does (§10.2).
 *
 * gsim-core's `routing::resolve_scope` partitions tags by port-kind, read from the first wire
 * touching the block and from the block's own `domain` when none does. The editor matched on tag
 * and visibility alone, so it called a From ambiguous that the compiler binds, and bound one the
 * compiler refuses.
 */
import { describe, expect, it } from "vitest";

import { type RoutingModel, resolveFrom } from "./goto-from-resolver";

const goto = (id: string, extra: object = {}) => ({
  id,
  type: "routing.goto",
  params: { tag: "CLK", visibility: "global" as const },
  ...extra,
});
const from = (id: string, extra: object = {}) => ({
  id,
  type: "routing.from",
  params: { tag: "CLK" },
  ...extra,
});
const wire = (fromBlock: string, toBlock: string, kind: string) => ({
  from: { block: fromBlock },
  to: { block: toBlock },
  kind,
});

describe("Goto/From tags are partitioned by port-kind (#418)", () => {
  // Two Gotos tagged CLK, one fed a signal and one a physical signal, both visible to both Froms.
  const twoKinds: RoutingModel = {
    blocks: [goto("g_sig"), goto("g_phys"), from("f_sig"), from("f_phys")],
    wires: [
      wire("src", "g_sig", "signal"),
      wire("psrc", "g_phys", "physical-signal"),
      wire("f_sig", "scope", "signal"),
      wire("f_phys", "sensor", "physical-signal"),
    ],
  };

  it("resolves each From to the Goto of its own kind, where it was called ambiguous", () => {
    expect(resolveFrom("f_sig", twoKinds)).toEqual({ id: "g_sig" });
    expect(resolveFrom("f_phys", twoKinds)).toEqual({ id: "g_phys" });
  });

  it("leaves a From unresolved whose only same-tag Goto has another kind", () => {
    const model: RoutingModel = {
      blocks: [goto("g_phys"), from("f_sig")],
      wires: [wire("psrc", "g_phys", "physical-signal"), wire("f_sig", "scope", "signal")],
    };
    expect(resolveFrom("f_sig", model)).toEqual({ error: "unresolved" });
  });

  it("reads an unwired block's kind from its own domain, and a wire outranks the domain", () => {
    const model: RoutingModel = {
      blocks: [
        goto("g_stub", { domain: "signal" }),
        // Its domain says signal, but the wire on it says physical-signal, and the wire wins.
        goto("g_wired", { domain: "signal" }),
        from("f_stub", { domain: "signal" }),
      ],
      wires: [wire("psrc", "g_wired", "physical-signal")],
    };
    expect(resolveFrom("f_stub", model)).toEqual({ id: "g_stub" });
  });

  it("still calls two Gotos of the same kind ambiguous", () => {
    const model: RoutingModel = {
      blocks: [goto("g1"), goto("g2"), from("f")],
      wires: [wire("a", "g1", "signal"), wire("b", "g2", "signal"), wire("f", "scope", "signal")],
    };
    expect(resolveFrom("f", model)).toEqual({ error: "ambiguous", candidates: ["g1", "g2"] });
  });
});
