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
