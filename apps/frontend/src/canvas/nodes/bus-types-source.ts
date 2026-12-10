/**
 * Where the port resolver reads the document's bus types from (#450).
 *
 * `count_of: "bus_members"` is the first variadic count that reads beyond the
 * block's own parameters: a bus creator has one input per member of the bus
 * type its `bus_type` parameter names, and the members live in the document's
 * `model.bus_types`. The resolver is called from a dozen places with only a
 * block's metadata and params, so rather than thread the declarations through
 * every one, the graph store registers a getter here once and the resolver
 * asks it at resolve time. Asking at resolve time, not caching, is the point:
 * an edit to a type is seen by the next render.
 */

export interface BusTypeDeclaration {
  name: string;
  members: string[];
}

let source: () => BusTypeDeclaration[] | undefined = () => undefined;

/** Called once by the graph store. Tests may call it with a fixed list. */
export function registerBusTypesSource(read: () => BusTypeDeclaration[] | undefined): void {
  source = read;
}

/** The members of the bus type named `name`, in declared order; empty when undeclared. */
export function busTypeMembers(name: unknown): string[] {
  if (typeof name !== "string" || name === "") return [];
  return source()?.find((entry) => entry.name === name)?.members ?? [];
}

/**
 * Run `work` with the resolver reading `types` instead of the registered source.
 *
 * For code that resolves ports against a model that is not the store's yet.
 * Loading a document routes its wires before the store holds it, and without
 * this a bus creator would resolve against the previous document's types:
 * no pins, so every wire into it was routed to nowhere (#367).
 */
export function withBusTypes<T>(types: BusTypeDeclaration[] | undefined, work: () => T): T {
  const previous = source;
  source = () => types;
  try {
    return work();
  } finally {
    source = previous;
  }
}
