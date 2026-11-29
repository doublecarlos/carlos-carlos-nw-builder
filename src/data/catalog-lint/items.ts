// Item checks: fields, categories, insignia, stats, publishes, defaults, game ids and max
// copies.

import type {
  Bonus,
  Schema,
  ItemPickerSlot,
  ItemPickerListSlot,
} from "../../types";
import { findParamSlot } from "../../lib/build-path";
import { resolvedOptions, isListValue } from "../../lib/param-options";
import { isQuality } from "../../lib/item-quality";
import { NO_CATEGORY } from "../catalog";
import { checkBounds } from "./inputs";
import { paramSlotMaps } from "./params";
import { reporter, statChecks } from "./stats";
import {
  INSIGNIA_SHAPES,
  type Item,
  type AuthoredSlot,
  type FilterDefaultsMap,
  type LintFinding,
} from "../../types";
import { NW_SLOTS, NW_FILTERS } from "../data";
import * as db from "../db";

// Every non-stat key an item may legitimately carry. Anything else is a typo, and a
// misspelled stat (`sevrity: 5000`) is invisible otherwise -- it simply never applies.
export const ITEM_FIELDS = new Set([
  "id",
  "name",
  "filter",
  "quality",
  "tags",
  "maxCopies",
  "allowedClass",
  "dynamicStats",
  "inlineRepetition",
  "bonuses",
  "shortDescription",
  "longDescription",
  "gameIds",
  "defaultParams",
  "publishes",
  "hideFromPicker",
  "replacedBy",
  "insigniaSlots",
  "insigniaShape",
  "preferredVariant",
  "insigniaRecipe",
]);

const SHAPES = new Set<string>(INSIGNIA_SHAPES);

export const isShape = (value: unknown) =>
  typeof value === "string" && SHAPES.has(value);

/** Rows that could hold `item` at once: one per `item_picker` offering it, unbounded for an
 *  `item_picker_list` or a `point_assignment`. Resolves candidates as `Db.forSlot` does. */
function rowsOffering(item: Item, slots: AuthoredSlot[]): number {
  let rows = 0;
  for (const slot of slots) {
    if (slot.type === "item_picker" || slot.type === "item_picker_list") {
      const candidate = slot.tags?.length
        ? (item.tags ?? []).some((tag) => slot.tags!.includes(tag))
        : !!slot.filter && slot.filter === item.filter;
      if (!candidate) continue;
      rows += slot.type === "item_picker" ? 1 : Number.POSITIVE_INFINITY;
    } else if (
      slot.type === "point_assignment" &&
      slot.filter === item.filter
    ) {
      rows += Number.POSITIVE_INFINITY;
    }
  }
  return rows;
}

/**
 * Within one filter a cap is either a category-wide fact or nobody's, so members carrying
 * `maxCopies` beside members that don't is an oversight. Quiet where a cap could never bind
 * (a filter one row alone can hold) or where the filter's own `defaultMaxCopies` (data/vocabulary.json)
 * already answers for every member. Warns rather than errors: unlimited is right for some
 * categories, and an item that means it says so with `maxCopies: 0`.
 */
export function validateMaxCopies(
  items: Item[],
  slots: AuthoredSlot[] = NW_SLOTS?.slots ?? [],
  filterDefaults: FilterDefaultsMap = db.filterDefaultsOf(NW_FILTERS),
): LintFinding[] {
  const findings: LintFinding[] = [];
  const byFilter = new Map<string, Item[]>();

  for (const item of items) {
    if (!item.filter) continue;
    if (filterDefaults[item.filter]?.defaultMaxCopies !== undefined) continue;
    if (rowsOffering(item, slots) < 2) continue;
    const group = byFilter.get(item.filter);
    if (group) group.push(item);
    else byFilter.set(item.filter, [item]);
  }

  for (const [filter, group] of byFilter) {
    const capped = group.filter((item) => item.maxCopies !== undefined);
    if (!capped.length || capped.length === group.length) continue;
    for (const item of group) {
      if (item.maxCopies !== undefined) continue;
      findings.push({
        level: "warn",
        kind: "item",
        name: item.id,
        message:
          `${capped.length} of ${group.length} "${filter}" items cap how many copies a ` +
          "build may hold and this one does not; set a max, or 0 to say it may repeat",
      });
    }
  }

  return findings;
}

/** Per-item checks: id, category, insignia fields, stats, publishes, defaults and game ids. */
export function validateItems(
  items: Item[],
  bonuses: Bonus[],
  schema: Schema,
  slots: AuthoredSlot[],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const report = reporter(findings);
  const { statKeys, checkStats, checkDynamicStats } = statChecks(
    schema,
    report,
  );
  const { paramSlots, paramSlotsById } = paramSlotMaps(slots);
  const byId = new Map(items.map((item) => [item.id, item]));
  const itemPickerFilters = new Set<string>(
    slots
      .filter(
        (
          slot,
        ): slot is (ItemPickerSlot | ItemPickerListSlot) & {
          filter: string;
        } =>
          (slot.type === "item_picker" || slot.type === "item_picker_list") &&
          !!slot.filter,
      )
      .map((slot) => slot.filter),
  );
  // Tags claimed by an item_picker slot instead of a filter -- an item carrying one of these
  // resolves into a slot the same way a matching `filter` would, so it counts as "in a slot"
  // for the checks below even though it has no `filter` of its own.
  const itemPickerTags = new Set<string>(
    slots
      .filter(
        (slot) =>
          slot.type === "item_picker" || slot.type === "item_picker_list",
      )
      .flatMap((slot) => slot.tags ?? []),
  );
  const pointAssignmentFilters = new Set<string>(
    slots
      .filter((slot) => slot.type === "point_assignment")
      .map((slot) => slot.filter),
  );
  const slotFilters = new Set<string>([
    ...itemPickerFilters,
    ...pointAssignmentFilters,
  ]);
  // The class vocabulary is whatever the catalog publishes at `class` -- there is no
  // class param to read options off any more. Falls back to a class *param*'s options when one
  // exists, so an overlay that still declares the old shape keeps linting sensibly.
  // Blank values are excluded either way: "" is not a class an item may be restricted to, and
  // accepting it would let a typo'd allowedClass pass silently.
  const classSlot = findParamSlot(slots, "class");
  const classes = new Set(
    [
      ...items.map((item) => item.publishes?.class),
      ...(classSlot ? (resolvedOptions(classSlot, items) ?? []) : []).map(
        (option) => option.value,
      ),
    ].filter((value): value is string => typeof value === "string" && !!value),
  );
  const bonusIds = new Set(bonuses.map((bonus) => bonus.id));
  const seenIds = new Set();
  const gameIdOwners = new Map<string, Set<string>>();

  for (const item of items) {
    if (!item.id) {
      report("error", "an item has no id", item.name);
      continue;
    }
    if (seenIds.has(item.id)) report("error", "duplicate item id", item.id);
    seenIds.add(item.id);

    // A tag-selected item_picker slot needs no `filter` at all -- an item matching one of its
    // tags is just as "in a slot" as one matching a `filter` exactly.
    const matchesPickerTag = (item.tags ?? []).some((tag) =>
      itemPickerTags.has(tag),
    );

    if (!item.filter) {
      if (!matchesPickerTag) {
        report(
          "error",
          "no category or tag; the item appears in no slot",
          item.id,
        );
      }
    } else if (!slotFilters.has(item.filter)) {
      if (!matchesPickerTag && item.filter !== NO_CATEGORY) {
        report(
          "warn",
          `category "${item.filter}" matches no slot, so nothing can equip it ` +
            `(use "${NO_CATEGORY}" for an item no slot picks)`,
          item.id,
        );
      }
    } else if (
      itemPickerFilters.has(item.filter) &&
      pointAssignmentFilters.has(item.filter)
    ) {
      report(
        "error",
        `category "${item.filter}" is claimed by both an item_picker slot and a ` +
          "point_assignment slot; which one resolves it is ambiguous",
        item.id,
      );
    } else if (
      pointAssignmentFilters.has(item.filter) &&
      !item.inlineRepetition
    ) {
      report(
        "warn",
        `category "${item.filter}" is a point_assignment slot's category, but this ` +
          "item has no inlineRepetition config, so it never appears as a row",
        item.id,
      );
    }

    if (item.inlineRepetition) {
      const problem = checkBounds(item.inlineRepetition, "inlineRepetition");
      if (problem) report("error", problem, item.id);
    }

    if (item.quality && !isQuality(item.quality))
      report("error", `quality "${item.quality}" is not a quality`, item.id);

    // A typo in any of these fails silently: the resolver simply never matches.
    if (item.insigniaShape && !isShape(item.insigniaShape))
      report(
        "error",
        `insigniaShape "${item.insigniaShape}" is not a shape`,
        item.id,
      );

    if (item.insigniaSlots) {
      if (item.insigniaSlots.length < 3 || item.insigniaSlots.length > 4) {
        report(
          "error",
          `insigniaSlots has ${item.insigniaSlots.length} entries; a mount has 3 or 4`,
          item.id,
        );
      }
      item.insigniaSlots.forEach((spec, i) => {
        const where = `insigniaSlots[${i}]`;
        if (spec.universal) {
          if (spec.shape)
            report(
              "error",
              `${where} is universal and also names a shape`,
              item.id,
            );
          if (spec.preferred && !isShape(spec.preferred))
            report(
              "error",
              `${where} preferred "${spec.preferred}" is not a shape`,
              item.id,
            );
        } else if (!spec.shape) {
          report("error", `${where} is neither universal nor shaped`, item.id);
        } else {
          if (!isShape(spec.shape))
            report(
              "error",
              `${where} shape "${spec.shape}" is not a shape`,
              item.id,
            );
          if (spec.preferred)
            report(
              "error",
              `${where} is a fixed slot, so its preferred shape does nothing`,
              item.id,
            );
        }
      });
    }

    if (item.insigniaRecipe) {
      if (item.insigniaRecipe.length < 3 || item.insigniaRecipe.length > 4) {
        report(
          "error",
          `insigniaRecipe has ${item.insigniaRecipe.length} shapes; a bonus takes 3 or 4`,
          item.id,
        );
      }
      for (const shape of item.insigniaRecipe) {
        if (!isShape(shape))
          report(
            "error",
            `insigniaRecipe shape "${shape}" is not a shape`,
            item.id,
          );
      }
    }

    if (item.preferredVariant) {
      const twin = byId.get(item.preferredVariant);
      if (!twin) {
        report(
          "error",
          `preferredVariant "${item.preferredVariant}" is not an item`,
          item.id,
        );
      } else {
        if (twin.insigniaShape !== item.insigniaShape)
          report(
            "error",
            `preferredVariant "${twin.id}" is ${twin.insigniaShape ?? "shapeless"}, not ${item.insigniaShape ?? "shapeless"}`,
            item.id,
          );
        if (twin.preferredVariant)
          report(
            "error",
            `preferredVariant "${twin.id}" declares one of its own`,
            item.id,
          );
      }
    }

    const stats: Record<string, unknown> = {};
    for (const key of Object.keys(item)) {
      if (statKeys.has(key)) stats[key] = item[key];
      else if (!ITEM_FIELDS.has(key)) {
        report(
          "error",
          `"${key}" is neither a stat nor an item field; it is ignored ` +
            "entirely, so a misspelled stat name silently does nothing",
          item.id,
        );
      }
    }
    checkStats(stats, "stat", item.id);

    for (const cls of item.allowedClass ?? []) {
      if (!classes.has(cls))
        report("error", `allowedClass "${cls}" is not a class`, item.id);
    }
    for (const [path, value] of Object.entries(item.publishes ?? {})) {
      if (!path) {
        report("error", "publishes has an empty path", item.id);
      } else if (paramSlots.has(path)) {
        // Two declarations of one value: the param's own control would show a value the
        // engine then overwrote from this item, with no hint on screen that it had.
        report(
          "error",
          `publishes "${path}" is already a build_parameter's path (${paramSlots.get(path)!.id}); the parameter's own value would be silently overridden`,
          item.id,
        );
      }
      if (value !== null && typeof value === "object") {
        report(
          "error",
          `publishes "${path}" must be a string, number or boolean`,
          item.id,
        );
      }
    }
    for (const [slotId, value] of Object.entries(item.defaultParams ?? {})) {
      const slot = paramSlotsById.get(slotId);
      if (!slot) {
        report(
          "error",
          `defaultParams "${slotId}" is not a build_parameter slot`,
          item.id,
        );
      } else if (slot.sharedInput) {
        report(
          "warn",
          `defaultParams "${slotId}" is a shared input; picking the item overwrites the value its readers share`,
          item.id,
        );
      } else if (slot.paramType === "list" && !isListValue(slot, value)) {
        report(
          "error",
          `defaultParams "${slotId}": "${value}" is not one of its options`,
          item.id,
        );
      }
    }
    for (const bonusId of item.bonuses ?? []) {
      if (!bonusIds.has(bonusId)) {
        report("warn", `bonus "${bonusId}" has no definition`, item.id);
      }
    }
    checkDynamicStats(item.dynamicStats, "dynamicStats", item.id);

    if (item.gameIds) {
      const seenInItem = new Set<string>();
      for (const gameId of item.gameIds) {
        if (typeof gameId !== "string" || !gameId) {
          report("error", "gameIds entry is not a non-empty string", item.id);
          continue;
        }
        if (seenInItem.has(gameId)) {
          report("warn", `gameIds has a duplicate entry "${gameId}"`, item.id);
        }
        seenInItem.add(gameId);
        const owners = gameIdOwners.get(gameId) ?? new Set<string>();
        owners.add(item.id);
        gameIdOwners.set(gameId, owners);
      }
    }
  }

  // Several items may claim one game id -- that is how an in-game item whose stats depend on
  // its slot is modelled (an enchantment's offense / defense / utility forms are three entries
  // but one `Hitem`). The importer tells them apart by which slot accepts which item, so the
  // claimants have to differ by `filter`; two sharing one is the case nothing can resolve.
  const filterOf = new Map(items.map((item) => [item.id, item.filter]));
  for (const [gameId, owners] of gameIdOwners) {
    if (owners.size < 2) continue;
    const byFilter = new Map<string | undefined, string[]>();
    for (const owner of owners) {
      const key = filterOf.get(owner);
      const list = byFilter.get(key);
      if (list) list.push(owner);
      else byFilter.set(key, [owner]);
    }
    for (const [filter, clash] of byFilter) {
      if (clash.length < 2) continue;
      report(
        "error",
        `gameId "${gameId}" is claimed by multiple "${filter ?? "(no filter)"}" items: ` +
          `${clash.join(", ")}. No slot could tell them apart, so the map would be ambiguous`,
      );
    }
  }

  return findings;
}
