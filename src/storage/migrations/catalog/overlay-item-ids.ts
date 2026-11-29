// Points an overlay's item references at the live ids of its `autoReplace` stubs, the way
// `migrateAutoReplacements` moves a build. Without it a condition naming an old id never
// matches, as builds only hold the new one. Idempotent.
//
// An entry saved under an old id stays where it is: moving it would override the new item
// with a copy of the old one, which only the layer's author can decide.
// `staleItemEntries` reports it with a fix.
import { autoReplacedId } from "../../../data/db";
import { GROUPS } from "../../../data/catalog";
import {
  itemRefScope,
  rewriteEntry,
  type CatalogEntryOf,
  type ItemRefScope,
  type MapId,
} from "../../../data/item-refs";
import { isAutoStub } from "../../../lib/item-replacement";
import type {
  AuthoredSlot,
  CatalogGroup,
  CatalogOverlay,
  Item,
} from "../../../types";

/** The catalog an overlay folds over, as far as its ids are concerned. */
export interface OverlayBase {
  items: readonly Item[];
  slots: readonly AuthoredSlot[];
}

/**
 * `overlay` with every item reference canonicalized against `base`'s stubs and its own, or
 * the same object when there is nothing to do.
 */
export function canonicalizeOverlayItems(
  overlay: CatalogOverlay,
  base: OverlayBase,
): CatalogOverlay {
  // The hops: a base stub stays in force under an overlay edit of the same id.
  const byId = new Map(base.items.map((item) => [item.id, item]));
  for (const [id, item] of Object.entries(overlay.items)) {
    if (isAutoStub(item) || !isAutoStub(byId.get(id))) {
      if (item) byId.set(id, item);
      else byId.delete(id);
    }
  }
  const map: MapId = (id) => autoReplacedId(byId, id);

  const slots = new Map(base.slots.map((slot) => [slot.id, slot]));
  for (const [id, slot] of Object.entries(overlay.slots)) {
    if (slot) slots.set(id, slot);
    else slots.delete(id);
  }
  const scope = itemRefScope(slots.values());

  let next = overlay;
  for (const group of GROUPS) {
    const entries = rewriteGroup(group, next[group], map, scope);
    if (entries !== next[group]) next = { ...next, [group]: entries };
  }
  return next;
}

/** Every entry of one group through its sites; the same record when none changes. */
function rewriteGroup<G extends CatalogGroup>(
  group: G,
  entries: CatalogOverlay[G],
  map: MapId,
  scope: ItemRefScope,
): CatalogOverlay[G] {
  const record = entries as Record<string, CatalogEntryOf<G> | null>;
  let out: typeof record | undefined;
  for (const [id, entry] of Object.entries(record)) {
    if (!entry) continue;
    const moved = rewriteEntry(group, entry, map, scope);
    if (moved !== entry) (out ??= { ...record })[id] = moved;
  }
  return (out as CatalogOverlay[G] | undefined) ?? entries;
}
