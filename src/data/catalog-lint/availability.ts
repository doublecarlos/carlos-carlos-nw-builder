// Slot `availableWhen` and `parent` checks: a slot's gate and parent must be satisfiable by
// something the catalog offers.

import type {
  Item,
  Bonus,
  AuthoredSlot,
  Authored,
  ItemPickerSlot,
  ItemPickerListSlot,
  ConditionWhen,
  BuildParameterSlot,
  LintFinding,
} from "../../types";
import { checkConditions, eachLeaf } from "./conditions";
import { parentOf } from "../../lib/slot-parent";

/** Leaves `availableWhen` cannot use: they read a bonus's own scope, and a slot has none. */
export const BONUS_ONLY_LEAVES: Record<string, string> = {
  input: "an input belongs to a bonus",
  formula: "a formula needs a bonus's scope",
};

/** What `checkSlotAvailability` resolves references against. */
export interface AvailabilityRefs {
  items: Item[];
  bonuses: Bonus[];
  slots: AuthoredSlot[];
}

/** Whether `item` is one of `slot`'s candidates, resolved as `Db.forSlot` does. */
export function offeredBy(
  slot: Authored<ItemPickerSlot> | Authored<ItemPickerListSlot>,
  item: Item,
) {
  return slot.tags?.length
    ? (item.tags ?? []).some((tag) => slot.tags!.includes(tag))
    : item.filter === slot.filter;
}

/**
 * The authoring errors in one slot's `availableWhen`: a slot type that cannot carry one, a
 * `default` that would refill a hidden slot, leaves that need a bonus scope, references to
 * nothing, and a condition the slot's own pick can meet.
 */
export function checkSlotAvailability(
  slot: AuthoredSlot,
  refs: AvailabilityRefs,
): string[] {
  const when = (slot as { availableWhen?: ConditionWhen }).availableWhen;
  if (!when) return [];
  if (slot.type !== "item_picker" && slot.type !== "item_picker_list")
    return [
      `${slot.id}: availableWhen is only meaningful on an item_picker or item_picker_list, this is a ${slot.type}`,
    ];

  const errors: string[] = [];
  if (slot.type === "item_picker" && slot.default)
    errors.push(
      `${slot.id}: a slot with availableWhen cannot have a default; it would refill the slot while hidden`,
    );

  const paramSlots = new Map<string, Authored<BuildParameterSlot>>();
  for (const other of refs.slots)
    if (other.type === "build_parameter") paramSlots.set(other.path, other);
  checkConditions(
    when,
    `${slot.id} availableWhen`,
    (level, message) => {
      if (level === "error") errors.push(message);
    },
    paramSlots,
  );

  const itemIds = new Set(refs.items.map((item) => item.id));
  const tags = new Set(refs.items.flatMap((item) => item.tags ?? []));
  const bonusIds = new Set(refs.bonuses.map((bonus) => bonus.id));

  eachLeaf(when, (key, spec) => {
    const reason = BONUS_ONLY_LEAVES[key];
    if (reason) {
      errors.push(
        `${slot.id}: availableWhen cannot use "${key}"; ${reason}, not to a slot`,
      );
      return;
    }
    if (key === "equipped") {
      const { tag, item } = (spec ?? {}) as { tag?: string; item?: string };
      if (tag != null && !tags.has(tag))
        errors.push(
          `${slot.id}: availableWhen reads tag "${tag}", which no item carries`,
        );
      if (tag == null && item != null && !itemIds.has(item))
        errors.push(
          `${slot.id}: availableWhen reads item "${item}", which does not exist`,
        );
    }
    if (key === "bonusOccurrences") {
      const bonus = (spec as { bonus?: string } | null)?.bonus;
      if (bonus == null) {
        errors.push(
          `${slot.id}: availableWhen's bonusOccurrences needs a "bonus"; a slot has no bonus of its own`,
        );
        return;
      }
      if (!bonusIds.has(bonus))
        errors.push(
          `${slot.id}: availableWhen reads bonus "${bonus}", which does not exist`,
        );
    }
  });
  if (metByPick(when, refs.items, slot))
    errors.push(
      `${slot.id}: availableWhen can be met by this slot's own pick; once cleared, the slot could never be filled again`,
    );
  return [...new Set(errors)];
}

/** Whether a pick in `slot` could meet an `equipped` or `bonusOccurrences` leaf of `when`. */
function metByPick(
  when: ConditionWhen,
  items: Item[],
  slot: Authored<ItemPickerSlot> | Authored<ItemPickerListSlot>,
): boolean {
  const own = items.filter((item) => offeredBy(slot, item));
  let met = false;
  eachLeaf(when, (key, spec) => {
    if (key === "equipped") {
      const { tag, item } = (spec ?? {}) as { tag?: string; item?: string };
      met ||= own.some((candidate) =>
        tag != null
          ? (candidate.tags ?? []).includes(tag)
          : candidate.id === item,
      );
    }
    if (key === "bonusOccurrences") {
      const bonus = (spec as { bonus?: string } | null)?.bonus;
      met ||=
        bonus != null &&
        own.some((candidate) => !!candidate.bonuses?.includes(bonus));
    }
  });
  return met;
}

/**
 * The authoring errors in one slot's `parent`: a slot type that cannot carry one, a parent
 * that is missing, not a top-level `item_picker` of the same section, and a parent condition
 * the slot's own pick can meet. A parent cannot be nested itself.
 */
export function checkSlotParent(
  slot: AuthoredSlot,
  refs: AvailabilityRefs,
): string[] {
  const parentId = (slot as { parent?: string }).parent;
  if (parentId === undefined) return [];
  if (slot.type !== "item_picker")
    return [
      `${slot.id}: parent is only meaningful on an item_picker, this is a ${slot.type}`,
    ];
  if (parentId === slot.id)
    return [`${slot.id}: a slot cannot be its own parent`];
  const parent = refs.slots.find((other) => other.id === parentId);
  if (!parent) return [`${slot.id}: parent "${parentId}" does not exist`];
  if (parent.type !== "item_picker")
    return [
      `${slot.id}: parent "${parentId}" is a ${parent.type}; only an item_picker can have nested slots`,
    ];
  if (parent.section !== slot.section)
    return [
      `${slot.id}: parent "${parentId}" is in section "${parent.section}", not "${slot.section}"`,
    ];
  if (parent.parent)
    return [
      `${slot.id}: parent "${parentId}" is nested itself; slots nest one level deep`,
    ];

  const errors: string[] = [];
  if (refs.slots.some((other) => parentOf(other) === slot.id))
    errors.push(
      `${slot.id}: has nested slots, so it cannot be nested itself; slots nest one level deep`,
    );
  if (parent.availableWhen && metByPick(parent.availableWhen, refs.items, slot))
    errors.push(
      `${slot.id}: the availableWhen of parent "${parentId}" can be met by this slot's own pick; once cleared, the slot could never be filled again`,
    );
  return errors;
}

export function validateSlotParents(refs: AvailabilityRefs): LintFinding[] {
  return refs.slots.flatMap((slot) =>
    checkSlotParent(slot, refs).map((message): LintFinding => ({
      level: "error",
      kind: "slot",
      name: slot.id,
      message,
    })),
  );
}

export function validateSlotAvailability(
  refs: AvailabilityRefs,
): LintFinding[] {
  return refs.slots.flatMap((slot) =>
    checkSlotAvailability(slot, refs).map((message): LintFinding => ({
      level: "error",
      kind: "slot",
      name: slot.id,
      message,
    })),
  );
}
