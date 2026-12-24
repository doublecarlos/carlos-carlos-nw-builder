// Moves stored reinforcements onto the slot model that names a slot by its gear piece and
// selects by a tag per piece. Builds and layers move to the new slot ids; a layer's own kits,
// jewels and slot copies move off the retired kit and jewel filters, or they drop out of
// every reinforcement picker. Idempotent: it never writes an id or filter it reads.
import { mapSlotIds } from "../../../lib/slot-fields";
import type { StoredState } from "./stored-state";
import type {
  AuthoredSlot,
  CatalogOverlay,
  Item,
  SectionPreset,
  SlotSection,
} from "../../../types";

export const REINFORCEMENT_FILTER = "reinforcement";

/** Each retired slot id and the id it became. Frozen: a record of what shipped. */
export const RENAMED_SLOTS: Record<string, string> = {
  "reinforcements.armorKit1": "reinforcements.head",
  "reinforcements.armorKit2": "reinforcements.armor",
  "reinforcements.armorKit3": "reinforcements.arms",
  "reinforcements.armorKit4": "reinforcements.boots",
  "reinforcements.jewel1": "reinforcements.neck",
  "reinforcements.jewel2": "reinforcements.ring1",
  "reinforcements.jewel3": "reinforcements.ring2",
  "reinforcements.jewel4": "reinforcements.waist",
};

/** The tags each retired filter's items fit. */
export const RETIRED_FILTER_TAGS: Record<string, readonly string[]> = {
  reinforcement_armor_kit: [
    "reinforcement:head",
    "reinforcement:armor",
    "reinforcement:arms",
    "reinforcement:boots",
  ],
  reinforcement_jewel: [
    "reinforcement:neck",
    "reinforcement:ring",
    "reinforcement:waist",
  ],
};

/** The tag each shipped reinforcement slot selects by. Any other slot on a retired filter
 *  selects by every tag of that filter, which offers the same items it did. */
export const SLOT_TAGS: Record<string, string> = {
  "reinforcements.head": "reinforcement:head",
  "reinforcements.armor": "reinforcement:armor",
  "reinforcements.arms": "reinforcement:arms",
  "reinforcements.boots": "reinforcement:boots",
  "reinforcements.neck": "reinforcement:neck",
  "reinforcements.ring1": "reinforcement:ring",
  "reinforcements.ring2": "reinforcement:ring",
  "reinforcements.waist": "reinforcement:waist",
};

const renamed = (slotId: string) => RENAMED_SLOTS[slotId] ?? slotId;
const namesRetired = (ids: Iterable<string>) =>
  [...ids].some((slotId) => slotId in RENAMED_SLOTS);

/** A build's stored slot fields moved onto the new slot ids. */
export function migrateReinforcementSlots(state: StoredState): StoredState {
  const fields = [
    state.choices,
    state.values,
    state.assignments,
    state.disabledSlots,
  ];
  if (!fields.some((field) => namesRetired(Object.keys(field ?? {}))))
    return state;
  return { ...state, ...mapSlotIds(state, renamed) };
}

/** `record` with its keys renamed. A key already holding the new id keeps its own entry. */
function renameKeys<T>(record: Record<string, T>): Record<string, T> {
  if (!namesRetired(Object.keys(record))) return record;
  const out: Record<string, T> = {};
  for (const [id, entry] of Object.entries(record))
    if (!(id in RENAMED_SLOTS)) out[id] = entry;
  for (const [id, entry] of Object.entries(record)) {
    const to = RENAMED_SLOTS[id];
    if (to && !(to in out)) out[to] = entry;
  }
  return out;
}

function renamePreset(preset: SectionPreset): SectionPreset {
  const named = [
    ...Object.keys(preset.choices ?? {}),
    ...Object.keys(preset.values ?? {}),
    ...Object.keys(preset.assignments ?? {}),
    ...(preset.clears ?? []),
  ];
  if (!namesRetired(named)) return preset;
  const migrated: SectionPreset = { ...preset };
  if (preset.choices) migrated.choices = renameKeys(preset.choices);
  if (preset.values) migrated.values = renameKeys(preset.values);
  if (preset.assignments) migrated.assignments = renameKeys(preset.assignments);
  if (preset.clears) migrated.clears = preset.clears.map(renamed);
  return migrated;
}

function renameSection(section: SlotSection): SlotSection {
  return namesRetired(section.slotIds)
    ? { ...section, slotIds: section.slotIds.map(renamed) }
    : section;
}

const retiredTags = (filter: string | undefined) =>
  filter === undefined ? undefined : RETIRED_FILTER_TAGS[filter];

function retagItem(item: Item): Item {
  const tags = retiredTags(item.filter);
  if (!tags) return item;
  const own = item.tags ?? [];
  return {
    ...item,
    filter: REINFORCEMENT_FILTER,
    tags: [...own, ...tags.filter((tag) => !own.includes(tag))],
  };
}

/** A slot under its new id, selecting by tag when it selected by a retired filter. */
function migrateSlot(slot: AuthoredSlot): AuthoredSlot {
  const next =
    slot.id in RENAMED_SLOTS ? { ...slot, id: renamed(slot.id) } : slot;
  if (next.type !== "item_picker" && next.type !== "item_picker_list")
    return next;
  const tags = retiredTags(next.filter);
  if (!tags) return next;
  const { filter: _retired, ...rest } = next;
  const own = SLOT_TAGS[next.id];
  return { ...rest, tags: own ? [own] : [...tags] };
}

/** Every entry of `record` through `step`; the same record when none changes. */
function mapEntries<T>(
  record: Record<string, T | null>,
  step: (entry: T) => T,
): Record<string, T | null> {
  let out: Record<string, T | null> | undefined;
  for (const [id, entry] of Object.entries(record)) {
    if (!entry) continue;
    const next = step(entry);
    if (next !== entry) (out ??= { ...record })[id] = next;
  }
  return out ?? record;
}

/** `overlay` on the new slot ids, with its retired-filter items and slots moved onto tags, or
 *  the same object when it holds none. A tombstone moves too, so a deleted slot stays deleted. */
export function migrateOverlayReinforcementSlots(
  overlay: CatalogOverlay,
): CatalogOverlay {
  const items = mapEntries(overlay.items, retagItem);
  const slots = mapEntries(renameKeys(overlay.slots), migrateSlot);
  const sections = mapEntries(overlay.sections, renameSection);
  const sectionPresets = mapEntries(overlay.sectionPresets, renamePreset);
  if (
    items === overlay.items &&
    slots === overlay.slots &&
    sections === overlay.sections &&
    sectionPresets === overlay.sectionPresets
  )
    return overlay;
  return { ...overlay, items, slots, sections, sectionPresets };
}
