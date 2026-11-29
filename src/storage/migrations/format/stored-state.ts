// The shape every format step takes and returns: a build's coerced maps, not yet a `Build`.
import { getPath, setPath } from "../../../lib/build-path";
import type { SlotData } from "../../../lib/slot-fields";
import type { Build } from "../../../types";

/** A value written at a shared input's path. */
export interface ContextWrite {
  path: string;
  value: number;
}

export interface StoredState extends SlotData {
  bonusValues: Build["bonusValues"];
  listRows: Build["listRows"];
  /** The stored context, a copy the steps may write into. */
  context: Record<string, unknown>;
  /** Values a step moved onto a shared input, applied once the context is coerced. */
  contextWrites: readonly ContextWrite[];
  /** Raw fields of a retired shape, held until their step takes them. */
  retired: { values?: unknown; occurrenceInputs?: unknown };
}

/** `state` without one retired field, and that field's raw value. */
export function takeRetired(
  state: StoredState,
  key: keyof StoredState["retired"],
): [unknown, StoredState] {
  const { [key]: raw, ...retired } = state.retired;
  return [raw, { ...state, retired }];
}

/** Sets each of `writes` in `context` unless it already holds a value there. */
export function applyContextWrites(
  context: Record<string, unknown>,
  writes: readonly ContextWrite[],
): void {
  for (const { path, value } of writes)
    if (getPath(context, path) === undefined) setPath(context, path, value);
}
