// Context paths a pick feeds (`ItemPickerSlot.path`), and the values such a path can hold.
//
// Pure over authored slots and a bare item array, so the catalog lint can call it with no `Db`
// in reach, the same way it calls `resolvedOptions`.

import type { AuthoredSlot, Item } from "../types";
import { findParamSlot } from "./build-path";
import {
  optionsFromItems,
  resolvedOptions,
  type ParamOption,
} from "./param-options";

/** The `item_picker` slot whose `path` is exactly `path`. */
export function pickerForPath<S extends AuthoredSlot>(
  slots: readonly S[],
  path: string,
): Extract<S, { type: "item_picker" }> | undefined {
  return slots.find(
    (slot): slot is Extract<S, { type: "item_picker" }> =>
      slot.type === "item_picker" && slot.path === path,
  );
}

/** The values `path` can hold, labeled: the options of the parameter storing it, or one per
 *  candidate of the picker feeding it. Undefined when no slot owns the path. */
export function pathOptions(
  slots: readonly AuthoredSlot[],
  items: Item[],
  path: string,
): ParamOption[] | undefined {
  const param = findParamSlot(slots, path);
  if (param) return resolvedOptions(param, items);
  const picker = pickerForPath(slots, path);
  if (!picker) return undefined;
  return optionsFromItems(picker, items).map((item) => ({
    value: item.id,
    label: item.name,
  }));
}
