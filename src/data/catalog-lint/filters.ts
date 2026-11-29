// Filter declaration checks: field names and declared categories nothing uses.

import type {
  FilterFieldsMap,
  LintFinding,
  FilterDef,
  Item,
  AuthoredSlot,
} from "../../types";
import * as db from "../db";
import { NW_FILTERS } from "../data";
import { ITEM_FIELDS } from "./items";
import { isRetiredItemField } from "../retired-fields";
import { usedFilters, NO_CATEGORY } from "../catalog";

/**
 * Every field a filter's `fields` names is a real item field. A misspelling would silently
 * hide a form group.
 */
export function validateFilterFields(
  filterFields: FilterFieldsMap = db.filterFieldsOf(NW_FILTERS),
): LintFinding[] {
  const findings: LintFinding[] = [];
  for (const [filter, fields] of Object.entries(filterFields)) {
    for (const field of fields) {
      if (ITEM_FIELDS.has(field)) continue;
      if (isRetiredItemField(field)) {
        findings.push({
          level: "warn",
          kind: "item",
          message: `category "${filter}" claims field "${field}", which is retired; remove it`,
        });
        continue;
      }
      findings.push({
        level: "error",
        kind: "item",
        message:
          `category "${filter}" claims field "${field}", which is not an item field; ` +
          "no form group answers to it, so the entry does nothing",
      });
    }
  }
  return findings;
}

/**
 * Warns about a declared filter that nothing uses, likely a leftover or a typo.
 * `NO_CATEGORY` is declared for its label before any item needs it, so it never warns.
 */
export function validateFilters(
  filters: FilterDef[],
  items: Item[],
  slots: AuthoredSlot[],
): LintFinding[] {
  const used = usedFilters(items, slots);
  return filters
    .filter((filter) => !used.has(filter.id) && filter.id !== NO_CATEGORY)
    .map((filter) => ({
      level: "warn" as const,
      kind: "filter" as const,
      name: filter.id,
      message: `category "${filter.id}" is declared, but no item or slot uses it`,
    }));
}
