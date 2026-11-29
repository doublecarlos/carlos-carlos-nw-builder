// Section layout and section preset checks.

import type {
  Slot,
  AuthoredSlot,
  SlotSection,
  LintFinding,
  SectionPreset,
  Bonus,
} from "../../types";
import { parseRowSlotId, rowSlot } from "../../lib/item-picker-list";
import { NW_SLOTS } from "../data";
import { isSharedInputSlot } from "../../engine/shared-inputs";
import { bonusValuesProblems } from "./inputs";

// The slot types a preset field may reference -- `validatePresets`' own check that e.g.
// `choices` only ever names an `item_picker` slot, not a `build_parameter` one wearing the
// wrong hat and silently doing nothing when applied. A list rather than one type because
// `assignments` addresses inline-repetition counts, which both instancing slot types carry.
const PRESET_FIELD_SLOT_TYPE = {
  params: ["build_parameter"],
  choices: ["item_picker"],
  values: ["item_picker"],
  assignments: ["point_assignment", "item_picker"],
} as const;

// The slot types `clears` can reset -- those that hold a build value, an `item_picker_list`
// included (naming the container resets every row it holds). A `separator`/`text` slot has
// nothing to clear, so naming one is an authoring mistake rather than a no-op.
const CLEARABLE_SLOT_TYPES: readonly Slot["type"][] = [
  "build_parameter",
  "item_picker",
  "item_picker_list",
  "point_assignment",
];

/** `slots` as a lookup that also answers for the row ids an `item_picker_list` expands into --
 *  db.ts's `slotFor`, for the validators, which have a slot list but no `Db`. */
function slotResolver(
  slots: AuthoredSlot[],
): (slotId: string) => AuthoredSlot | undefined {
  const byId = new Map(slots.map((slot) => [slot.id, slot]));
  return (slotId) => {
    const authored = byId.get(slotId);
    if (authored) return authored;
    const row = parseRowSlotId(slotId);
    const list = row ? byId.get(row.listId) : undefined;
    return list?.type === "item_picker_list"
      ? rowSlot(list, row!.index)
      : undefined;
  };
}

/**
 * Lint the layout. Errors for a slot whose section does not exist and for duplicate section
 * ids; warnings for stale ids in `slotIds`/`sectionOrder` (which `compose` ignores) and for
 * empty sections.
 */
export function validateSections(
  sections: SlotSection[],
  slots: AuthoredSlot[],
  sectionOrder?: readonly string[],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const sectionIds = new Set<string>();
  const slotsById = new Map(slots.map((slot) => [slot.id, slot]));
  const memberCount = new Map<string, number>();
  for (const slot of slots)
    memberCount.set(slot.section, (memberCount.get(slot.section) ?? 0) + 1);

  for (const section of sections) {
    if (sectionIds.has(section.id)) {
      findings.push({
        level: "error",
        kind: "section",
        name: section.id,
        message: `section "${section.id}" is defined more than once`,
      });
      continue;
    }
    sectionIds.add(section.id);
    if (!memberCount.get(section.id)) {
      findings.push({
        level: "warn",
        kind: "section",
        name: section.id,
        message: `section "${section.id}" has no slots`,
      });
    }
    for (const slotId of section.slotIds) {
      const slot = slotsById.get(slotId);
      if (!slot) {
        findings.push({
          level: "warn",
          kind: "section",
          name: section.id,
          message: `section "${section.id}" orders "${slotId}", which is not a slot; the entry is ignored`,
        });
      } else if (slot.section !== section.id) {
        findings.push({
          level: "warn",
          kind: "section",
          name: section.id,
          message: `section "${section.id}" orders "${slotId}", which belongs to section "${slot.section}"; the entry is ignored`,
        });
      }
    }
  }

  for (const slot of slots) {
    if (sectionIds.has(slot.section)) continue;
    findings.push({
      level: "error",
      kind: "slot",
      name: slot.id,
      message: `${slot.id}: section "${slot.section}" does not exist, so the slot is never shown`,
    });
  }

  for (const sectionId of sectionOrder ?? []) {
    if (sectionIds.has(sectionId)) continue;
    findings.push({
      level: "warn",
      kind: "section",
      name: sectionId,
      message: `sectionOrder names "${sectionId}", which is not a section; the entry is ignored`,
    });
  }

  return findings;
}

/**
 * Lint every `SectionPreset`: duplicate ids, a missing section, and slot references that are
 * missing, belong to another section, or have the wrong type for their field. With `bonuses`,
 * its `bonusValues` too (`bonusValuesProblems`).
 */
export function validatePresets(
  presets: SectionPreset[],
  slots: AuthoredSlot[],
  sections: SlotSection[] = NW_SLOTS.sections ?? [],
  bonuses?: Bonus[],
): LintFinding[] {
  const bonusById = bonuses && new Map(bonuses.map((b) => [b.id, b]));
  const findings: LintFinding[] = [];
  const resolve = slotResolver(slots);
  const sectionIds = new Set(sections.map((section) => section.id));
  const seenIds = new Set<string>();

  for (const preset of presets) {
    if (!preset.id) {
      findings.push({
        level: "error",
        kind: "sectionPreset",
        message: `a preset in section "${preset.section}" has no id`,
      });
    } else if (seenIds.has(preset.id)) {
      findings.push({
        level: "error",
        kind: "sectionPreset",
        name: preset.id,
        message: `preset "${preset.id}" is defined more than once`,
      });
    } else {
      seenIds.add(preset.id);
    }

    if (!sectionIds.has(preset.section)) {
      findings.push({
        level: "error",
        kind: "sectionPreset",
        name: preset.id,
        message: `preset "${preset.id}": section "${preset.section}" does not exist`,
      });
    }

    for (const [field, expectedTypes] of Object.entries(
      PRESET_FIELD_SLOT_TYPE,
    ) as [keyof typeof PRESET_FIELD_SLOT_TYPE, readonly Slot["type"][]][]) {
      for (const slotId of Object.keys(
        preset[field as keyof typeof PRESET_FIELD_SLOT_TYPE] ?? {},
      )) {
        const slot = resolve(slotId);
        if (!slot) {
          findings.push({
            level: "error",
            kind: "sectionPreset",
            name: preset.id,
            message: `preset "${preset.id}": "${slotId}" (in ${field}) is not a known slot`,
          });
        } else if (!expectedTypes.includes(slot.type)) {
          findings.push({
            level: "error",
            kind: "sectionPreset",
            name: preset.id,
            message: `preset "${preset.id}": "${slotId}" is a ${slot.type} slot, but ${field} only applies to ${expectedTypes.map((type) => `a ${type}`).join(" or ")} slot`,
          });
        } else if (slot.section !== preset.section) {
          findings.push({
            level: "error",
            kind: "sectionPreset",
            name: preset.id,
            message: `preset "${preset.id}" (section "${preset.section}"): "${slotId}" belongs to section "${slot.section}"`,
          });
        } else if (isSharedInputSlot(slot)) {
          findings.push({
            level: "warn",
            kind: "sectionPreset",
            name: preset.id,
            message: `preset "${preset.id}": "${slotId}" is a shared input; applying the preset overwrites the value its readers share`,
          });
        }
      }
    }

    if (bonusById)
      for (const message of bonusValuesProblems(preset.bonusValues, bonusById))
        findings.push({
          level: "error",
          kind: "sectionPreset",
          name: preset.id,
          message: `preset "${preset.id}": ${message}`,
        });

    // `clears` is a bare list rather than a keyed map, and it accepts any of the three
    // value-holding slot types, so it can't ride the PRESET_FIELD_SLOT_TYPE loop above.
    for (const slotId of preset.clears ?? []) {
      const slot = resolve(slotId);
      if (!slot) {
        findings.push({
          level: "error",
          kind: "sectionPreset",
          name: preset.id,
          message: `preset "${preset.id}": "${slotId}" (in clears) is not a known slot`,
        });
      } else if (!CLEARABLE_SLOT_TYPES.includes(slot.type)) {
        findings.push({
          level: "error",
          kind: "sectionPreset",
          name: preset.id,
          message: `preset "${preset.id}": "${slotId}" is a ${slot.type} slot, which holds no value to clear`,
        });
      } else if (slot.section !== preset.section) {
        findings.push({
          level: "error",
          kind: "sectionPreset",
          name: preset.id,
          message: `preset "${preset.id}" (section "${preset.section}"): "${slotId}" belongs to section "${slot.section}"`,
        });
      }
    }
  }
  return findings;
}
