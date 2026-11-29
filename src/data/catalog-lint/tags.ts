// Tag vocabulary: which tags the catalog uses or tests, and checks on declared tags.

import {
  type ConditionWhen,
  type Bonus,
  type AuthoredSlot,
  type Item,
  type Db,
  type TagDef,
  type LintFinding,
  BADGE_TONES,
} from "../../types";
import { eachLeaf } from "./conditions";
import { formulaSites, parseFormula } from "../../engine/formula";
import * as db from "../db";
import { isBadgeTone } from "../../lib/tag-badges";

/** Every tag an `equipped` leaf of `when` tests. */
function conditionTags(when: ConditionWhen | undefined, out: Set<string>) {
  eachLeaf(when, (key, spec) => {
    const tag = key === "equipped" ? (spec as { tag?: unknown }).tag : null;
    if (typeof tag === "string" && tag) out.add(tag);
  });
}

/**
 * Every tag a rule tests: `equipped` condition leaves in bonuses and slots, and `tagged()`
 * reads in bonus formulas. These read as their label wherever the rule is explained.
 */
export function testedTags(
  bonuses: Bonus[],
  slots: AuthoredSlot[],
): Set<string> {
  const tags = new Set<string>();
  for (const slot of slots)
    if ("availableWhen" in slot) conditionTags(slot.availableWhen, tags);
  for (const bonus of bonuses) {
    for (const grant of bonus.grants ?? []) {
      conditionTags(grant.when, tags);
      for (const variant of grant.variants ?? [])
        conditionTags(variant.when, tags);
    }
    for (const { ref } of formulaSites(bonus)) {
      if (typeof ref?.formula !== "string") continue;
      for (const tag of parseFormula(ref.formula).reads.tags) tags.add(tag);
    }
  }
  return tags;
}

/**
 * Every tag the catalog uses: items' `tags`, every tag a slot selects or scales by, and every
 * tag a rule tests. A declaration in data/vocabulary.json is optional metadata on top of these.
 */
export function usedTags(
  items: Item[],
  bonuses: Bonus[],
  slots: AuthoredSlot[],
): Set<string> {
  const used = testedTags(bonuses, slots);
  for (const item of items) for (const tag of item.tags ?? []) used.add(tag);
  for (const slot of slots) {
    const selected =
      slot.type === "build_parameter"
        ? [
            ...(slot.optionsFrom?.tags ?? []),
            ...(slot.scaler?.applies?.tags ?? []),
          ]
        : "tags" in slot
          ? (slot.tags ?? [])
          : [];
    for (const tag of selected) used.add(tag);
  }
  return used;
}

const knownTagsCache = new WeakMap<Db, readonly string[]>();

/** Every tag a catalog knows, sorted: the declared ones plus every one in use. It depends on
 *  the catalog alone, so it is built once per `Db`. */
export function knownTags(catalogDb: Db): readonly string[] {
  const memoized = knownTagsCache.get(catalogDb);
  if (memoized) return memoized;
  const tags = [
    ...new Set<string>([
      ...catalogDb.tags.map((tag) => tag.id),
      ...usedTags(catalogDb.items, catalogDb.bonuses, catalogDb.authoredSlots),
    ]),
  ].sort();
  knownTagsCache.set(catalogDb, tags);
  return tags;
}

/**
 * Warns about a tested tag with no label, which would read as raw tag text in an unmet
 * condition, and about a declared tag nothing uses, likely a leftover or a typo. Rejects a
 * badge with an unknown tone, which would render with no color.
 */
export function validateTags(
  tags: TagDef[],
  items: Item[],
  bonuses: Bonus[],
  slots: AuthoredSlot[],
): LintFinding[] {
  const labeled = db.labelMap(tags);
  const used = usedTags(items, bonuses, slots);
  const findings: LintFinding[] = [];
  for (const tag of tags) {
    if (!tag.badge || isBadgeTone(tag.badge.tone)) continue;
    findings.push({
      level: "error",
      kind: "tag",
      name: tag.id,
      message: `tag "${tag.id}" has a badge tone "${tag.badge.tone}", which is not one of ${BADGE_TONES.join(", ")}`,
    });
  }
  for (const tag of [...testedTags(bonuses, slots)].sort()) {
    if (labeled.has(tag)) continue;
    findings.push({
      level: "warn",
      kind: "tag",
      name: tag,
      message: `tag "${tag}" is tested by a condition but has no label; it reads as the raw tag`,
    });
  }
  for (const tag of tags) {
    if (used.has(tag.id)) continue;
    findings.push({
      level: "warn",
      kind: "tag",
      name: tag.id,
      message: `tag "${tag.id}" is declared, but no item, slot or condition uses it`,
    });
  }
  return findings;
}
