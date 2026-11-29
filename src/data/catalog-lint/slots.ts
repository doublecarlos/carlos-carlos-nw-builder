// Per-slot shape checks, defaults, labels, shared pickers and scaler targets.

import {
  type AuthoredSlot,
  type LintFinding,
  ROW_LABEL_TYPES,
  type Authored,
  type BuildParameterSlot,
  type Item,
  type FilterDef,
  type Bonus,
  type ItemPickerSlot,
} from "../../types";
import { shadowsBuildContext, ENGINE_PARAM_PATHS } from "./params";
import { controlProblem } from "./inputs";
import { DEDICATED_LEAF_FOR_PATH } from "./conditions";
import { offeredBy } from "./availability";
import * as db from "../db";
import { readsCandidates, readerTags } from "../shared-readers";

export function validateSlots(slots: AuthoredSlot[]): LintFinding[] {
  const findings: LintFinding[] = [];
  const seenPaths = new Map<string, string>();
  for (const slot of slots) {
    // Read off the raw object: the other variants do not declare the field, which is how a
    // file can still arrive carrying it.
    if (
      (slot as { toggleable?: unknown }).toggleable !== undefined &&
      slot.type !== "item_picker" &&
      slot.type !== "item_picker_list"
    ) {
      findings.push({
        level: "error",
        kind: "item",
        message: `${slot.id}: toggleable is only meaningful on an item_picker or item_picker_list, this is a ${slot.type}`,
      });
    }
    if (
      (slot as { rowLabel?: unknown }).rowLabel !== undefined &&
      !ROW_LABEL_TYPES.includes(slot.type)
    ) {
      findings.push({
        level: "error",
        kind: "item",
        message: `${slot.id}: rowLabel is only meaningful on a row slot, this is a ${slot.type}`,
      });
    }
    if (slot.type === "point_assignment") {
      if (!slot.filter) {
        findings.push({
          level: "error",
          kind: "item",
          message: `${slot.id}: point_assignment slot has no filter`,
        });
      }
      continue;
    }
    if (slot.type === "item_picker" || slot.type === "item_picker_list") {
      const hasFilter = !!slot.filter;
      const hasTags = !!slot.tags?.length;
      if (!hasFilter && !hasTags) {
        findings.push({
          level: "error",
          kind: "item",
          message: `${slot.id}: ${slot.type} slot has neither a filter nor tags`,
        });
      } else if (hasFilter && hasTags) {
        findings.push({
          level: "error",
          kind: "item",
          message: `${slot.id}: ${slot.type} slot has both a filter and tags; pick one, resolving both is ambiguous`,
        });
      }
      // Read off the raw object: a list's rows each hold their own pick, so one path would
      // have several values.
      const path = (slot as { path?: unknown }).path;
      if (path !== undefined) {
        if (slot.type === "item_picker_list") {
          findings.push({
            level: "error",
            kind: "slot",
            name: slot.id,
            message: `${slot.id}: path is only meaningful on a single item_picker; a list's rows would each set it`,
          });
        } else if (typeof path !== "string" || !path) {
          findings.push({
            level: "error",
            kind: "slot",
            name: slot.id,
            message: `${slot.id}: path must be a non-empty context path`,
          });
        } else {
          const owner = seenPaths.get(path);
          if (owner) {
            findings.push({
              level: "error",
              kind: "slot",
              name: slot.id,
              message: `${slot.id}: path "${path}" duplicates ${owner}'s; one of them would silently override the other`,
            });
          } else {
            seenPaths.set(path, slot.id);
          }
        }
      }
      if (slot.type === "item_picker_list") {
        const rows = slot.defaultRows;
        if (rows !== undefined && (!Number.isInteger(rows) || rows < 0)) {
          findings.push({
            level: "error",
            kind: "item",
            message: `${slot.id}: defaultRows must be a whole number of rows, got ${rows}`,
          });
        }
        continue;
      }
      // With no `default` the only state `disallowEmpty` forbids is the one every fresh build
      // starts in.
      if (slot.disallowEmpty && !slot.default) {
        findings.push({
          level: "error",
          kind: "item",
          message: `${slot.id}: disallowEmpty needs a default; without one every fresh build starts in the state it forbids`,
        });
      }
      continue;
    }
    if (slot.type !== "build_parameter") continue;
    if (!slot.path) {
      findings.push({
        level: "error",
        message: `${slot.id}: build_parameter slot has no path`,
        kind: "item",
      });
      continue;
    }
    const owner = seenPaths.get(slot.path);
    if (owner) {
      findings.push({
        level: "error",
        kind: "item",
        message: `${slot.id}: path "${slot.path}" duplicates ${owner}'s; they would silently share one value`,
      });
    } else {
      seenPaths.set(slot.path, slot.id);
    }
    if (shadowsBuildContext(slot.path)) {
      findings.push({
        level: "error",
        kind: "item",
        message: `${slot.id}: path "${slot.path}" shadows a BuildContext field`,
      });
    }
    if (slot.optionsFrom) {
      if (slot.paramType !== "list") {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: optionsFrom is only meaningful on a list param; this is a ${slot.paramType}`,
        });
      }
      if (slot.options) {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: has both options and optionsFrom; pick one, resolving both is ambiguous`,
        });
      }
      // Same "exactly one selector" rule `item_picker` has: a slot
      // resolves its candidates one way or the other, never both.
      const hasFilter = !!slot.optionsFrom.filter;
      const hasTags = !!slot.optionsFrom.tags?.length;
      if (!hasFilter && !hasTags) {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: optionsFrom has neither a filter nor tags`,
        });
      } else if (hasFilter && hasTags) {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: optionsFrom has both a filter and tags; pick one, resolving both is ambiguous`,
        });
      }
    }
    if (slot.paramType === "list") {
      if (slot.options?.some((option) => option.value === "")) {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: has an option with an empty value; set allowEmpty instead, the picker draws its own empty row`,
        });
      }
      // Same rule as an item picker's `disallowEmpty`: a fresh build starts on the default.
      if (!slot.allowEmpty && !slot.default) {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: a list param without allowEmpty needs a default; without one every fresh build starts empty`,
        });
      }
    }
    const control = controlProblem({ ...slot, type: slot.paramType }, slot.id);
    if (control)
      findings.push({
        level: "error",
        kind: "slot",
        name: slot.id,
        message: control,
      });
    if (slot.scaler) {
      // A scaler's value becomes a multiplier, so only a numeric param can carry one; an
      // unknown `mode` would silently resolve as `absolute` in bonus.ts.
      if (slot.paramType !== "number" && slot.paramType !== "percent") {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: scaler is only meaningful on a number or percent param; this is a ${slot.paramType}`,
        });
      }
      const mode: unknown = slot.scaler.mode;
      if (mode !== "relative" && mode !== "absolute") {
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: scaler mode must be "relative" or "absolute", got ${JSON.stringify(mode)}`,
        });
      }
    }
    if (slot.valueLabels !== undefined) {
      const problem = valueLabelsProblem(slot);
      if (problem)
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: ${problem}`,
        });
    }
    if (slot.sharedInput)
      for (const problem of sharedInputSlotProblems(slot))
        findings.push({
          level: "error",
          kind: "slot",
          name: slot.id,
          message: `${slot.id}: ${problem}`,
        });
  }
  return findings;
}

/** What is wrong with a parameter's `valueLabels`, or null. Each key is a whole number
 *  within the bounds, as only those can be stepped to or picked. */
function valueLabelsProblem(slot: Authored<BuildParameterSlot>): string | null {
  if (slot.paramType !== "number")
    return "value labels are for a number parameter";
  const labels: unknown = slot.valueLabels;
  if (!labels || typeof labels !== "object" || Array.isArray(labels))
    return "value labels map values to labels";
  for (const [key, text] of Object.entries(labels)) {
    const value = Number(key);
    if (!Number.isInteger(value) || String(value) !== key)
      return `value label "${key}" is not a whole number`;
    if (
      (slot.min !== undefined && value < slot.min) ||
      (slot.max !== undefined && value > slot.max)
    )
      return `value label "${key}" is outside the bounds`;
    if (typeof text !== "string" || !text.trim())
      return `value label "${key}" is empty`;
  }
  return null;
}

/** What a `sharedInput` slot cannot carry. Its value is read only through the bonus inputs
 *  referencing it, and its row sits in the Shared inputs section, so it has no scaler and no
 *  reader of its own. */
function sharedInputSlotProblems(slot: Authored<BuildParameterSlot>): string[] {
  const out: string[] = [];
  if (!slot.label?.trim())
    out.push(
      "a shared input needs a label, or its row and every reader's control read as its id",
    );
  if (slot.quick)
    out.push(
      "a shared input has its row in the Shared inputs section, so it cannot be quick",
    );
  if (slot.scaler)
    out.push("a shared input is read through bonus inputs, not as a scaler");
  if (slot.paramType === "list" || slot.optionsFrom)
    out.push("a shared input is a boolean, number or percent");
  const engineRead =
    Object.hasOwn(ENGINE_PARAM_PATHS, slot.path) ||
    Object.hasOwn(DEDICATED_LEAF_FOR_PATH, slot.path) ||
    slot.path.startsWith("toggles.");
  if (engineRead)
    out.push(
      `path "${slot.path}" is read directly by the engine or a condition, not through bonus inputs`,
    );
  return out;
}

/**
 * Lint every `ItemPickerSlot.default` against the catalog: an id that does not exist, or is
 * not one of that slot's own candidates, leaves the slot quietly empty in every fresh build.
 * Split out of `validateSlots` because it is the one slot rule needing the item list too.
 */
export function validateSlotDefaults(
  slots: AuthoredSlot[],
  items: Item[],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const byId = new Map(items.map((item) => [item.id, item]));

  for (const slot of slots) {
    if (slot.type !== "item_picker" || !slot.default) continue;
    const item = byId.get(slot.default);
    if (!item) {
      findings.push({
        level: "error",
        kind: "slot",
        name: slot.id,
        message: `${slot.id}: default "${slot.default}" does not exist`,
      });
      continue;
    }
    // Same `filter` XOR `tags` resolution `Db.forSlot` does: a default the slot would never
    // offer is silently no default at all.
    if (!offeredBy(slot, item)) {
      findings.push({
        level: "error",
        kind: "slot",
        name: slot.id,
        message: `${slot.id}: default "${slot.default}" is not one of this slot's own candidates`,
      });
    }
  }

  return findings;
}

/** Warns on a slot with neither a label nor a labeled category, since it would read as its id. */
export function validateSlotLabels(
  slots: AuthoredSlot[],
  filters: FilterDef[],
): LintFinding[] {
  const labels = db.labelMap(filters);
  return slots
    .filter(
      (slot) =>
        db.LABELED_SLOT_TYPES.includes(slot.type) &&
        !slot.label &&
        !db.categoryLabel(
          slot.type,
          "filter" in slot ? slot.filter : undefined,
          labels,
        ),
    )
    .map((slot) => ({
      level: "warn" as const,
      kind: "slot" as const,
      name: slot.id,
      message: `${slot.id}: has no label and no labeled category, so it reads as its id`,
    }));
}

/** What a shared picker cannot carry, and the readers it cannot have. Its readers are derived
 *  from the tags its candidates carry, so a tag that makes a bonus a reader must stay on
 *  those candidates: on ordinary gear it would make the bonus a reader for the wrong reason. */
export function validateSharedPickers(
  slots: AuthoredSlot[],
  items: Item[],
  bonuses: Bonus[],
  filters: FilterDef[],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const report = (slot: AuthoredSlot, message: string) =>
    findings.push({
      level: "error",
      kind: "slot",
      name: slot.id,
      message: `${slot.id}: ${message}`,
    });
  const labels = db.labelMap(filters);
  for (const slot of slots) {
    if (!(slot as { sharedInput?: unknown }).sharedInput) continue;
    if (slot.type === "build_parameter") continue;
    if (slot.type !== "item_picker") {
      report(
        slot,
        `only a param or a single item_picker can be shared, this is a ${slot.type}`,
      );
      continue;
    }
    // A shared pick is always shown and always equipped, so nothing may prune or hide it.
    const banned: [keyof Authored<ItemPickerSlot>, string][] = [
      ["quick", "has its row in the Shared inputs section"],
      ["availableWhen", "is never pruned"],
      ["parent", "has no parent"],
      ["toggleable", "is never switched off"],
      ["list", "is a single pick"],
    ];
    for (const [field, reason] of banned)
      if (slot[field] !== undefined && slot[field] !== false)
        report(slot, `a shared picker ${reason}, so it cannot set ${field}`);
    if (!slot.label && !db.categoryLabel(slot.type, slot.filter, labels))
      report(
        slot,
        "a shared picker needs a label or a labeled category, or its row and every reader's control read as its id",
      );
    const candidates = items.filter((item) => offeredBy(slot, item));
    const candidateIds = new Set(candidates.map((item) => item.id));
    for (const bonus of bonuses) {
      if (!readsCandidates(bonus, candidates)) continue;
      for (const tag of readerTags(bonus, candidates)) {
        const stray = items.find(
          (item) => item.tags?.includes(tag) && !candidateIds.has(item.id),
        );
        if (stray)
          report(
            slot,
            `bonus "${bonus.id}" reads it through tag "${tag}", which "${stray.id}" also carries outside its candidates`,
          );
      }
    }
  }
  return findings;
}

/**
 * Warns about a scaler whose `applies` names a filter or tag no item carries. A renamed
 * category would otherwise leave its items silently unscaled.
 */
export function validateScalerTargets(
  slots: AuthoredSlot[],
  items: Item[],
): LintFinding[] {
  const filters = new Set(items.map((item) => item.filter));
  const tags = new Set(items.flatMap((item) => item.tags ?? []));
  const findings: LintFinding[] = [];
  for (const slot of slots) {
    if (slot.type !== "build_parameter" || !slot.scaler?.applies) continue;
    const { filter = [], tags: appliesTags = [] } = slot.scaler.applies;
    const missing = [
      ...filter
        .filter((id) => !filters.has(id))
        .map((id) => `category "${id}"`),
      ...appliesTags
        .filter((tag) => !tags.has(tag))
        .map((tag) => `tag "${tag}"`),
    ];
    for (const target of missing) {
      findings.push({
        level: "warn",
        kind: "slot",
        name: slot.id,
        message: `${slot.id}: scaler applies to ${target}, which no item carries; it scales nothing there`,
      });
    }
  }
  return findings;
}
