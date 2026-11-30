// Moving or copying one overlay entry from one layer to another. The entry travels verbatim,
// a tombstone included; references to other entries stay ids and resolve through the composed
// catalog as before.
import * as catalog from "../data/catalog";
import type { CatalogGroup, CatalogOverlay } from "../types";

export interface TransferResult {
  from: CatalogOverlay;
  to: CatalogOverlay;
}

/** Whether `overlay` has its own entry, a tombstone included, for `id` in `group`. */
export const hasEntry = (
  overlay: CatalogOverlay,
  group: CatalogGroup,
  id: string,
): boolean => Object.hasOwn(overlay[group] ?? {}, id);

/** The two overlays after moving `id` from `from` to `to`, overwriting whatever `to` held.
 *  `keepSource` leaves `from` as it was. Null when `from` has no entry to move. */
export function transferEntry(
  from: CatalogOverlay,
  to: CatalogOverlay,
  group: CatalogGroup,
  id: string,
  { keepSource = false }: { keepSource?: boolean } = {},
): TransferResult | null {
  if (!hasEntry(from, group, id)) return null;
  const entry = from[group][id];
  const target =
    entry === null
      ? { ...to, [group]: { ...to[group], [id]: null } }
      : catalog.upsert(to, group, id, entry);
  return {
    from: keepSource ? from : catalog.revert(from, group, id),
    to: target,
  };
}
