// References to `autoReplace` stubs. Builds only ever hold the live id, so a condition, default
// or preset naming a stub silently never matches.

import type {
  AuthoredSlot,
  Bonus,
  CatalogGroup,
  CatalogOverlay,
  Item,
  LintFinding,
  SectionPreset,
} from "../../types";
import { NW_ITEMS } from "../data";
import { autoReplacedId } from "../db";
import {
  ITEM_REF_SITES,
  itemRefScope,
  type CatalogEntryOf,
} from "../item-refs";
import { isAutoStub } from "../../lib/item-replacement";

const KIND: Record<CatalogGroup, LintFinding["kind"]> = {
  items: "item",
  bonuses: "bonus",
  sectionPresets: "sectionPreset",
  slots: "slot",
  sections: "section",
  filters: "filter",
  tags: "tag",
};

/** Every field naming an `autoReplace` stub, with the item it resolves to. */
export function validateItemRefs(catalog: {
  items: Item[];
  bonuses: Bonus[];
  presets: SectionPreset[];
  slots: AuthoredSlot[];
}): LintFinding[] {
  const findings: LintFinding[] = [];
  const byId = new Map(catalog.items.map((item) => [item.id, item]));
  const scope = itemRefScope(catalog.slots);

  const check = <G extends CatalogGroup>(
    group: G,
    entries: readonly CatalogEntryOf<G>[],
  ) => {
    for (const site of ITEM_REF_SITES[group]) {
      for (const entry of entries) {
        site.rewrite(
          entry,
          (id) => {
            if (isAutoStub(byId.get(id)))
              findings.push({
                level: "error",
                kind: KIND[group],
                name: entry.id,
                message: `${site.field} names "${id}", an autoReplace stub; use "${autoReplacedId(byId, id)}"`,
              });
            return id;
          },
          scope,
        );
      }
    }
  };
  check("items", catalog.items);
  check("bonuses", catalog.bonuses);
  check("sectionPresets", catalog.presets);
  check("slots", catalog.slots);

  return findings;
}

/**
 * Every entry `overlay` holds under an id `shipped` has made an `autoReplace` stub. Builds only
 * hold the new id, so the entry applies to nothing, and a tombstone cuts old builds off from
 * the replacement. Moving it is the author's call, as it overrides the new item, so each
 * finding carries the fix: move it, or drop it when an entry under the new id already wins.
 */
export function staleItemEntries(
  overlay: CatalogOverlay,
  shipped: readonly Item[] = NW_ITEMS,
): LintFinding[] {
  const byId = new Map(shipped.map((item) => [item.id, item]));
  const findings: LintFinding[] = [];
  for (const [id, entry] of Object.entries(overlay.items)) {
    if (!isAutoStub(byId.get(id)) || isAutoStub(entry)) continue;
    const to = autoReplacedId(byId, id);
    const taken = to in overlay.items;
    const what = entry ? "edited" : "removed";
    findings.push({
      level: "error",
      kind: "item",
      name: id,
      message:
        `${what} under "${id}", which the shipped catalog auto-replaces with "${to}"; ` +
        (taken
          ? `this layer also has "${to}", which wins`
          : "builds no longer hold the old id"),
      fix: { kind: taken ? "dropItem" : "moveItem", from: id, to },
    });
  }
  return findings;
}
