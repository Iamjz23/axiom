import type { BoardEdge, BoardNode } from "../domain/types";

/** Position/measurement are not read by the normal wire's caption, endpoint
 * variant or arm count. Order, id and the full immutable data object are. */
export function sameWireReaders(before: BoardNode[], after: BoardNode[]): boolean {
  return before === after || before.length === after.length &&
    before.every((node, i) => node.id === after[i].id && node.data === after[i].data);
}

function sameOwnValues(lhs: object, rhs: object, comparableChild?: (key: PropertyKey, left: unknown, right: unknown) => boolean): boolean {
  const a = lhs as Record<PropertyKey, unknown>;
  const b = rhs as Record<PropertyKey, unknown>;
  const keys = Reflect.ownKeys(a);
  return keys.length === Reflect.ownKeys(b).length && keys.every(key =>
    Object.hasOwn(b, key) && (Object.is(a[key], b[key]) || !!comparableChild?.(key, a[key], b[key])),
  );
}

function sameRecords(left: unknown, right: unknown): boolean {
  return !!left && !!right && typeof left === "object" && typeof right === "object" &&
    Object.getPrototypeOf(left) === Object.prototype && Object.getPrototypeOf(right) === Object.prototype &&
    sameOwnValues(left, right);
}

/** Only these three plain containers are rebuilt by the wire renderer. All
 * their values, callbacks and any unfamiliar nested objects remain exact. */
export function sameRenderedWire(left: BoardEdge, right: BoardEdge): boolean {
  return sameOwnValues(left, right, (key, a, b) =>
    (key === "data" || key === "style" || key === "markerEnd") && sameRecords(a, b),
  );
}
