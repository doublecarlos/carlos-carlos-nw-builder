// Moves the picks of the retired `options.scenario` list onto the shared enemy rank and the
// Location pick. Idempotent: it writes no row it reads and keeps a value the build holds.
import { parseRowSlotId } from "../../../lib/item-picker-list";
import { SLOT_FIELDS, mapSlotIds } from "../../../lib/slot-fields";
import type { SlotData } from "../../../lib/slot-fields";
import type { ContextWrite, StoredState } from "./stored-state";
import type { CatalogOverlay, SectionPreset } from "../../../types";

const RETIRED_LIST = "options.scenario";

/** The shared Location pick. Frozen, like the tables below: a record of what shipped, not a
 *  view of `data/slots.json`. */
export const LOCATION_SLOT = "shared.location";

/** The enemy rank each enemy flag item became. Boss is the rank's default, so Non-boss needs
 *  a value of its own: Solo, the strongest rank below Boss. */
export const FLAG_VALUES: Record<string, ContextWrite> = {
  "enemy-type-boss": { path: "shared.enemyRank", value: 6 },
  "enemy-type-non-boss": { path: "shared.enemyRank", value: 5 },
};

/** The location flag items, which kept their ids as Location picks. */
export const LOCATION_FLAGS: readonly string[] = [
  "location-chult",
  "location-thay",
  "location-wildspace",
];

const isRetiredRow = (slotId: string) =>
  parseRowSlotId(slotId)?.listId === RETIRED_LIST;

/**
 * A build's stored rows and row count with the retired list's dropped, the context values its
 * enemy flag picks set queued, the first stored winning a path, and its first location pick in
 * stored order moved onto Location unless that already holds one. A pick of any other item is
 * dropped with its row, as no slot shows it.
 */
export function migrateScenarioFlags(state: StoredState): StoredState {
  const flags: ContextWrite[] = [];
  let location: string | undefined;
  for (const [slotId, itemId] of Object.entries(state.choices)) {
    if (!isRetiredRow(slotId)) continue;
    const flag = FLAG_VALUES[itemId];
    if (flag && !flags.some(({ path }) => path === flag.path)) flags.push(flag);
    if (LOCATION_FLAGS.includes(itemId)) location ??= itemId;
  }
  const hasRows = SLOT_FIELDS.some((key) =>
    Object.keys(state[key]).some(isRetiredRow),
  );
  const hasCount = RETIRED_LIST in state.listRows;
  if (!hasRows && !hasCount) return state;
  const { [RETIRED_LIST]: _retired, ...listRows } = state.listRows;
  const out: StoredState = {
    ...state,
    ...(hasRows
      ? mapSlotIds(state, (slotId) => (isRetiredRow(slotId) ? null : slotId))
      : {}),
    listRows,
    contextWrites: [...state.contextWrites, ...flags],
  };
  return withLocation(out, location);
}

/** `stored` with `location` picked on Location, unless it holds a pick already. */
function withLocation<T extends SlotData>(
  stored: T,
  location: string | undefined,
): T {
  if (!location || stored.choices[LOCATION_SLOT]) return stored;
  return {
    ...stored,
    choices: { ...stored.choices, [LOCATION_SLOT]: location },
  };
}

/** One preset with the retired list's rows dropped. Its flags are not carried: a preset sets
 *  the slots of its own section, and the shared inputs have none it can name. */
function migratePreset(preset: SectionPreset): SectionPreset {
  const named = [
    ...Object.keys(preset.choices ?? {}),
    ...Object.keys(preset.values ?? {}),
    ...Object.keys(preset.assignments ?? {}),
    ...(preset.clears ?? []),
  ];
  if (!named.some(isRetiredRow)) return preset;
  const drop = <T>(field: Record<string, T> | undefined) =>
    field &&
    Object.fromEntries(
      Object.entries(field).filter(([slotId]) => !isRetiredRow(slotId)),
    );
  const migrated: SectionPreset = { ...preset };
  if (preset.choices) migrated.choices = drop(preset.choices);
  if (preset.values) migrated.values = drop(preset.values);
  if (preset.assignments) migrated.assignments = drop(preset.assignments);
  if (preset.clears)
    migrated.clears = preset.clears.filter((slotId) => !isRetiredRow(slotId));
  return migrated;
}

/** An overlay's authored presets, migrated. */
export function migrateOverlayScenarioFlags(
  overlay: CatalogOverlay,
): CatalogOverlay {
  const sectionPresets: CatalogOverlay["sectionPresets"] = {};
  for (const [id, preset] of Object.entries(overlay.sectionPresets))
    sectionPresets[id] = preset ? migratePreset(preset) : preset;
  return { ...overlay, sectionPresets };
}
