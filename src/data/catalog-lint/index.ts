// Lint for the composed catalog. `validate` runs every pass; each file holds the passes for
// one part of the catalog, and the editor forms call single passes directly.

import type {
  Item,
  Bonus,
  Schema,
  SectionPreset,
  AuthoredSlot,
  SlotSection,
  FilterDef,
  TagDef,
  LintFinding,
} from "../../types";
import { NW_SCHEMA, NW_SLOTS, NW_FILTERS, NW_TAGS } from "../data";
import * as db from "../db";
import {
  validateSlots,
  validateSlotDefaults,
  validateSlotLabels,
  validateSharedPickers,
  validateScalerTargets,
} from "./slots";
import { validateSlotAvailability, validateSlotParents } from "./availability";
import { validateSections, validatePresets } from "./sections";
import { validateParamSchema, validateParamReaders } from "./params";
import {
  validateBonuses,
  validateBonusAttachments,
  validateRankTiers,
} from "./bonuses";
import { validateReplacements } from "./replacements";
import { validateItemRefs, staleItemEntries } from "./item-refs";
import { validateItems, validateMaxCopies } from "./items";
import { validateStableSlots, validateRequiredSlots } from "./required";
import { validateFilterFields, validateFilters } from "./filters";
import { validateTags } from "./tags";

export {
  validateSlots,
  validateSlotDefaults,
  validateSlotLabels,
  validateSharedPickers,
  validateScalerTargets,
  validateSlotAvailability,
  validateSlotParents,
  validateSections,
  validatePresets,
  validateParamSchema,
  validateParamReaders,
  validateBonuses,
  validateBonusAttachments,
  validateRankTiers,
  validateReplacements,
  validateItemRefs,
  staleItemEntries,
  validateItems,
  validateMaxCopies,
  validateStableSlots,
  validateRequiredSlots,
  validateFilterFields,
  validateFilters,
  validateTags,
};
export { checkBounds, bonusValuesProblems } from "./inputs";
export {
  BONUS_ONLY_LEAVES,
  checkSlotAvailability,
  checkSlotParent,
} from "./availability";
export { knownTags } from "./tags";
export { STABLE_ROLE_FILTER, requiredSlotReason } from "./required";

/**
 * Lint the composed catalog. Warnings are things that are probably a mistake; errors are
 * things the engine will misread or silently drop. `sectionOrder` is the layer's own, since
 * the composed layout has already applied it.
 */
export function validate(
  items: Item[],
  bonuses: Bonus[],
  schema: Schema = NW_SCHEMA,
  presets: SectionPreset[] = NW_SLOTS.presets ?? [],
  slots: AuthoredSlot[] = NW_SLOTS?.slots ?? [],
  sections: SlotSection[] = NW_SLOTS?.sections ?? [],
  filters: FilterDef[] = NW_FILTERS,
  sectionOrder?: readonly string[],
  tags: TagDef[] = NW_TAGS,
): LintFinding[] {
  return [
    ...validateSlots(slots),
    ...validateSlotDefaults(slots, items),
    ...validateSlotAvailability({ items, bonuses, slots }),
    ...validateSlotParents({ items, bonuses, slots }),
    ...validateSections(sections, slots, sectionOrder),
    ...validatePresets(presets, slots, sections, bonuses),
    ...validateParamSchema(slots, schema),
    ...validateParamReaders(slots, bonuses),
    ...validateBonusAttachments(items, bonuses),
    ...validateRankTiers(items, bonuses),
    ...validateReplacements(items, schema, bonuses),
    ...validateItemRefs({ items, bonuses, presets, slots }),
    ...validateMaxCopies(items, slots, db.filterDefaultsOf(filters)),
    ...validateStableSlots(slots),
    ...validateFilterFields(db.filterFieldsOf(filters)),
    ...validateFilters(filters, items, slots),
    ...validateSlotLabels(slots, filters),
    ...validateSharedPickers(slots, items, bonuses, filters),
    ...validateTags(tags, items, bonuses, slots),
    ...validateScalerTargets(slots, items),
    ...validateRequiredSlots(slots, sections),
    ...validateItems(items, bonuses, schema, slots),
    ...validateBonuses(items, bonuses, schema, slots),
  ];
}
