// Storage format migrations, run by `normalize` and `normalizeLayerOverlay`. Each reads a frozen
// record of what shipped, never the catalog. Steps run in array order and are idempotent; an
// entry without an overlay step says why.
import { migrateClassToChoice } from "./class";
import { migrateListSlots, migrateOverlayListSlots } from "./list-slots";
import { migrateOccurrenceInputs } from "./occurrence-inputs";
import {
  migrateOverlayReinforcementSlots,
  migrateReinforcementSlots,
} from "./reinforcement-slots";
import { migrateRetiredInputs } from "./retired-inputs";
import {
  migrateOverlayScenarioFlags,
  migrateScenarioFlags,
} from "./scenario-flags";
import { migrateFlatSettings, migrateOverlaySettings } from "./settings-layout";
import { takeRetired } from "./stored-state";
import type { StoredState } from "./stored-state";
import type { CatalogOverlay } from "../../../types";

export interface Migration {
  name: string;
  /** One step over the stored build state. Idempotent. */
  build?: (state: StoredState) => StoredState;
  /** The same change over an authored overlay. Idempotent. */
  overlay?: (overlay: CatalogOverlay) => CatalogOverlay;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    // First, so a flat bonus stat is ranked by the slot id it was stored under.
    name: "settings layout",
    build: (state) => {
      const [flat, rest] = takeRetired(state, "values");
      return flat === undefined
        ? rest
        : { ...rest, ...migrateFlatSettings(flat, rest) };
    },
    overlay: migrateOverlaySettings,
  },
  {
    name: "class to choice",
    build: migrateClassToChoice,
    // No overlay step: a preset sets its section's slots and never stored a context.
  },
  {
    name: "list slots",
    build: migrateListSlots,
    overlay: migrateOverlayListSlots,
  },
  {
    // After list slots, which moved the fixed location and enemy type slots onto rows.
    name: "scenario flags",
    build: migrateScenarioFlags,
    overlay: migrateOverlayScenarioFlags,
  },
  {
    name: "occurrence inputs",
    build: (state) => {
      const [occurrences, rest] = takeRetired(state, "occurrenceInputs");
      return occurrences === undefined
        ? rest
        : {
            ...rest,
            bonusValues: migrateOccurrenceInputs(occurrences, rest.bonusValues),
          };
    },
    // No overlay step: `normalizeOverlay` drops a preset's occurrence counts.
  },
  {
    // After occurrence inputs, whose counts can land on a retired input, and scenario flags,
    // whose Location pick wins.
    name: "retired inputs",
    build: migrateRetiredInputs,
    // No overlay step: a preset cannot name the shared input, and the retired one is inert.
  },
  {
    name: "reinforcement slots",
    build: migrateReinforcementSlots,
    overlay: migrateOverlayReinforcementSlots,
  },
];

/** `state` through every build step. */
export const migrateBuild = (state: StoredState): StoredState =>
  MIGRATIONS.reduce((next, { build }) => build?.(next) ?? next, state);

/** `overlay` through every overlay step. */
export const migrateOverlay = (overlay: CatalogOverlay): CatalogOverlay =>
  MIGRATIONS.reduce((next, step) => step.overlay?.(next) ?? next, overlay);
