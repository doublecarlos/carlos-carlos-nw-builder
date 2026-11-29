// `Item.replacedBy` chain checks, including what an auto replacement may carry.

import type { Item, Schema, Bonus, LintFinding } from "../../types";
import { NW_SCHEMA } from "../data";
import {
  REPLACEMENT_DEPTH,
  replacementIdOf,
  isAutoReplacement,
  replacementValuesOf,
  replacementBonusValuesOf,
} from "../../lib/item-replacement";
import { bonusValuesProblems } from "./inputs";
import { NO_CATEGORY } from "../catalog";

/**
 * Every `Item.replacedBy` chain has to end somewhere real. A broken one never crashes -- it
 * just silently leaves builds on an item they were meant to move off, which only a lint finds.
 * Errors throughout: no reading of a self-reference, cycle, over-long chain or dangling target
 * is intentional.
 */
export function validateReplacements(
  items: Item[],
  schema: Schema = NW_SCHEMA,
  bonuses: Bonus[] = [],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const byId = new Map(items.map((item) => [item.id, item]));
  const bonusById = new Map(bonuses.map((bonus) => [bonus.id, bonus]));
  const statKeys = new Set(schema.statKeys);

  for (const item of items) {
    if (!item.replacedBy) continue;
    const target = replacementIdOf(item.replacedBy);
    if (target === item.id) {
      findings.push({
        level: "error",
        kind: "item",
        name: item.id,
        message: "replacedBy points at itself",
      });
      continue;
    }
    if (!byId.has(target)) {
      findings.push({
        level: "error",
        kind: "item",
        name: item.id,
        message: `replacedBy "${target}" does not exist`,
      });
      continue;
    }
    const auto = isAutoReplacement(item.replacedBy);
    findings.push(...autoReplaceProblems(item));
    // A seed reaches `Build.values` only through a `dynamicStats` entry on the item the
    // migration lands on, so one naming a stat that item lacks is silently dropped. An auto hop
    // lands where its run of auto hops ends; an offer at the end of the whole chain.
    const seeds = Object.entries(replacementValuesOf(item.replacedBy));
    if (seeds.length) {
      const final = endOfChain(byId, item, auto);
      const declared = new Set(
        (final?.dynamicStats ?? []).map((config) => config.stat),
      );
      for (const [stat, value] of seeds) {
        if (!statKeys.has(stat)) {
          findings.push({
            level: "error",
            kind: "item",
            name: item.id,
            message: `replacedBy seeds "${stat}", which is not a stat in the schema`,
          });
        } else if (typeof value !== "number" || !Number.isFinite(value)) {
          findings.push({
            level: "error",
            kind: "item",
            name: item.id,
            message: `replacedBy seeds ${stat} with a non-finite value`,
          });
        } else if (final && !declared.has(stat)) {
          findings.push({
            level: "error",
            kind: "item",
            name: item.id,
            message:
              `replacedBy seeds ${stat}, but "${final.id}" declares no dynamicStats ` +
              "entry for it; the value would be dropped on migration",
          });
        }
      }
    }

    // Bonus seeds land only on a bonus the item ending the chain carries.
    const bonusSeeds = replacementBonusValuesOf(item.replacedBy);
    if (Object.keys(bonusSeeds).length) {
      const carried = new Set(endOfChain(byId, item, auto)?.bonuses ?? []);
      const problems = [
        ...bonusValuesProblems(bonusSeeds, bonusById),
        ...Object.keys(bonusSeeds)
          .filter((id) => bonusById.has(id) && !carried.has(id))
          .map(
            (id) =>
              `bonusValues "${id}" is not on the replacement; it would be dropped on migration`,
          ),
      ];
      for (const problem of problems)
        findings.push({
          level: "error",
          kind: "item",
          name: item.id,
          message: `replacedBy ${problem}`,
        });
    }

    // One finding per item whose chain loops or runs too long: neither migrates at all.
    const seen = new Set<string>([item.id]);
    let cursor: string | undefined = target;
    let hops = 0;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      hops++;
      const next: Item["replacedBy"] = byId.get(cursor)?.replacedBy;
      cursor = next ? replacementIdOf(next) : undefined;
    }
    if (cursor) {
      findings.push({
        level: "error",
        kind: "item",
        name: item.id,
        message: `replacedBy chain loops back to "${cursor}"`,
      });
    } else if (hops > REPLACEMENT_DEPTH) {
      findings.push({
        level: "error",
        kind: "item",
        name: item.id,
        message: `replacedBy chain runs past ${REPLACEMENT_DEPTH} hops`,
      });
    }
  }
  return findings;
}

/** Fields an `autoReplace` stub may carry: its identity, the hidden flag and the hop itself.
 *  Nothing reads anything else on it, so more would rot into a stale duplicate. */
const AUTO_STUB_FIELDS = new Set([
  "id",
  "name",
  "filter",
  "hideFromPicker",
  "replacedBy",
]);

/** What is wrong with `item` as an `autoReplace` stub; nothing when it is not one. */
function autoReplaceProblems(item: Item): LintFinding[] {
  const entry = item.replacedBy;
  if (!entry || typeof entry === "string" || entry.autoReplace === undefined)
    return [];
  const finding = (message: string): LintFinding => ({
    level: "error",
    kind: "item",
    name: item.id,
    message,
  });
  if (typeof entry.autoReplace !== "boolean")
    return [finding("replacedBy autoReplace must be true or false")];
  if (!entry.autoReplace) return [];
  const findings: LintFinding[] = [];
  if (item.hideFromPicker !== true)
    findings.push(
      finding(
        "an autoReplace stub needs hideFromPicker, or it is offered as a pick",
      ),
    );
  // In a slot's category the stub is still a candidate there, listed beside its replacement
  // whenever hidden items are shown.
  if (item.filter !== NO_CATEGORY)
    findings.push({
      ...finding(
        `an autoReplace stub belongs in "${NO_CATEGORY}"; in "${item.filter}" it stays a hidden candidate of that category's slots`,
      ),
      level: "warn",
    });
  const extra = Object.keys(item).filter((key) => !AUTO_STUB_FIELDS.has(key));
  if (extra.length)
    findings.push(
      finding(
        `an autoReplace stub carries only its id, name, filter and hideFromPicker; ` +
          `remove ${extra.join(", ")}`,
      ),
    );
  return findings;
}

/** The item a chain ends on, or undefined if it cycles or dangles (reported separately).
 *  `autoOnly` stops before the first hop that is not `autoReplace`. */
function endOfChain(
  byId: Map<string, Item>,
  start: Item,
  autoOnly = false,
): Item | undefined {
  const seen = new Set<string>([start.id]);
  let item: Item | undefined = start;
  while (item?.replacedBy) {
    if (autoOnly && !isAutoReplacement(item.replacedBy)) break;
    const next = replacementIdOf(item.replacedBy);
    if (seen.has(next)) return undefined;
    seen.add(next);
    item = byId.get(next);
    if (!item) return undefined;
  }
  return item;
}
