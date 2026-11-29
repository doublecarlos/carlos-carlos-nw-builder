// Moves the class of a build saved before the class became an `item_picker` pick.
import { fromData as baseDb, itemPublishing } from "../../../data/db";
import { REQUIRED_SLOT_IDS } from "../../../lib/demo-slots";
import type { StoredState } from "./stored-state";

/**
 * Builds saved before the class became an `item_picker` pick stored the class as a bare
 * `context.class` string. The value lives in `choices` like any other pick now, and is
 * published back into the context by the equipped class item, so an old build migrates by
 * looking up whichever item publishes the class it used to name.
 *
 * Leaves `context.class` in place rather than deleting it: it is inert (nothing reads it any
 * more, and a published value wins regardless), and dropping it would make the migration lossy
 * for a stored class that has no item to resolve to.
 */
export function migrateClassToChoice(state: StoredState): StoredState {
  const stored = state.context.class;
  const slotId = REQUIRED_SLOT_IDS.class.id;
  if (state.choices[slotId] || typeof stored !== "string" || !stored)
    return state;
  const itemId = itemPublishing(baseDb(), "class", stored);
  return itemId
    ? { ...state, choices: { ...state.choices, [slotId]: itemId } }
    : state;
}
