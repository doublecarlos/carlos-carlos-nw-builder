// Moves the class of a build saved before the class became an `item_picker` pick.
import { fromData as baseDb } from "../../../data/db";
import { REQUIRED_SLOT_IDS } from "../../../lib/demo-slots";
import type { StoredState } from "./stored-state";

/**
 * Builds saved before the class became an `item_picker` pick stored the class as a bare
 * `context.class` string. The value lives in `choices` like any other pick now, and a class
 * item's id is the class value it stands for, so an old build migrates by picking the item
 * with that id.
 *
 * Leaves `context.class` in place rather than deleting it: it is inert (the picked value wins
 * regardless), and dropping it would make the migration lossy for a stored class that has no
 * item to resolve to.
 */
export function migrateClassToChoice(state: StoredState): StoredState {
  const stored = state.context.class;
  const slotId = REQUIRED_SLOT_IDS.class.id;
  if (state.choices[slotId] || typeof stored !== "string" || !stored)
    return state;
  const isClassItem = baseDb()
    .forSlot(slotId)
    .some((item) => item.id === stored);
  return isClassItem
    ? { ...state, choices: { ...state.choices, [slotId]: stored } }
    : state;
}
