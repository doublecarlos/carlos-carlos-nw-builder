// Build parameter path checks against the engine's context and the schema.

import type { Authored, BuildParameterSlot } from "../../types";
import type {
  AuthoredSlot,
  Schema,
  LintFinding,
  Bonus,
  Item,
} from "../../types";
import { NW_SCHEMA } from "../data";
import { formulaSites, parseFormula } from "../../engine/formula";
import { base } from "../catalog";
import { conditionPaths } from "./conditions";

// BuildContext's own field names (types.ts). A path colliding with one of these would corrupt
// engine state on write: a bare "forte"/"toggles" replaces the whole object, and a path nested
// under a scalar field ("class.tier") overwrites that scalar with an object.
const CONTEXT_SCALAR_KEYS = new Set([
  "class",
  "role",
  "damageType",
  "duration",
  "enemies",
  "magnitude",
  "m32Forte",
]);

const CONTEXT_CONTAINER_KEYS = new Set(["forte", "toggles"]);

// Param paths the engine reads directly off `BuildContext`, each with the reader that needs
// it. Without a `build_parameter` slot at the path, the value cannot be changed.
export const ENGINE_PARAM_PATHS: Record<string, string> = {
  role: "the engine picks the role's stat weights from it",
  damageType: "the engine picks physical or magical damage from it",
  duration: "duration conditions read it",
  enemies: "enemy-count conditions read it",
  magnitude: "the engine scales damage by it",
  m32Forte: "the engine picks how forte contributes from it",
  "forte.primary": "the engine splits forte by it",
  "forte.secondaryA": "the engine splits forte by it",
  "forte.secondaryB": "the engine splits forte by it",
};

export function shadowsBuildContext(path: string): boolean {
  const [head, ...rest] = path.split(".");
  return rest.length === 0
    ? CONTEXT_CONTAINER_KEYS.has(head)
    : CONTEXT_SCALAR_KEYS.has(head);
}

// Engine-coupled list params whose option set is fixed by data/schema.json, not by the slot.
// `schema.json` is not overlayable, so an option the schema does not know resolves through a
// silent fallback (`?? schema.roles.dps`, or a stat key the vector simply has no column for) --
// wrong numbers, no error. The `allowedClass` lint below is the same shape: validate authored
// values against the vocabulary that actually decides them.
const SCHEMA_BACKED_PARAM_PATHS: Record<string, "role" | "statKey"> = {
  role: "role",
  "forte.primary": "statKey",
  "forte.secondaryA": "statKey",
  "forte.secondaryB": "statKey",
};

/**
 * Every option an engine-coupled list param offers has to be a value `schema.json` knows --
 * a real `schema.roles` key, or a real `StatKey`. An empty option is `validateSlots`' to
 * report.
 */
export function validateParamSchema(
  slots: AuthoredSlot[],
  schema: Schema = NW_SCHEMA,
): LintFinding[] {
  const findings: LintFinding[] = [];
  const vocabulary = {
    role: new Set(Object.keys(schema.roles ?? {})),
    statKey: new Set(schema.statKeys ?? []),
  };
  for (const slot of slots) {
    if (slot.type !== "build_parameter" || slot.paramType !== "list") continue;
    const kind = SCHEMA_BACKED_PARAM_PATHS[slot.path];
    if (!kind) continue;
    for (const option of slot.options ?? []) {
      if (!option.value || vocabulary[kind].has(option.value)) continue;
      findings.push({
        level: "error",
        kind: "slot",
        name: slot.id,
        message:
          `${slot.id}: option "${option.value}" is not a ` +
          `${kind === "role" ? "role in schema.roles" : "stat key in schema.statKeys"}; ` +
          `the engine would fall back silently and compute the wrong numbers`,
      });
    }
  }
  return findings;
}

/**
 * A shipped `build_parameter` removed by an overlay, while a bonus still gates on its path.
 * conditions.ts's `param` leaf fails closed on a key it cannot resolve, so the bonus does not
 * error -- it just quietly stops applying, which is the hardest kind of data bug to notice.
 * A warning rather than an error: removing the param may well be the point, and the fix
 * (dropping the condition too) is the author's call.
 */
export function validateParamReaders(
  slots: AuthoredSlot[],
  bonuses: Bonus[],
): LintFinding[] {
  const livePaths = new Set(
    slots
      .filter((slot) => slot.type === "build_parameter")
      .map((slot) => slot.path),
  );
  const missing = new Map<string, string>(); // path -> the shipped slot id that had it
  for (const slot of base().slots) {
    if (slot.type !== "build_parameter") continue;
    if (!livePaths.has(slot.path)) missing.set(slot.path, slot.id);
  }
  if (!missing.size) return [];

  const findings: LintFinding[] = [];
  for (const bonus of bonuses) {
    const read = new Set<string>();
    for (const grant of bonus.grants ?? []) {
      conditionPaths(grant.when, read);
      // Only `when` carries a condition leaf, and a `problem` rides on its grant's own
      // `when`. Formulas report their own reads below.
      for (const variant of grant.variants ?? [])
        conditionPaths(variant.when, read);
    }
    for (const { ref } of formulaSites(bonus)) {
      if (typeof ref?.formula !== "string") continue;
      const { reads } = parseFormula(ref.formula);
      for (const path of [...reads.params, ...reads.scalers]) read.add(path);
    }
    for (const path of read) {
      const slotId = missing.get(path);
      if (!slotId) continue;
      findings.push({
        level: "warn",
        kind: "bonus",
        name: bonus.id,
        message:
          `reads parameter "${path}", but ${slotId} has been removed; the condition ` +
          `fails closed, so this bonus silently never applies`,
      });
    }
  }
  return findings;
}

/** Every build_parameter slot, by path and by id. */
/** What a `param` leaf can read at a path: a parameter's stored value, or the item id a
 *  picker naming the path feeds, with every item that picker can hold. */
export type ParamReader =
  | Authored<BuildParameterSlot>
  | {
      type: "item_picker";
      id: string;
      path: string;
      candidates: ReadonlySet<string>;
    };

/** Every path a `param` leaf can read, by path. */
export function paramReaders(
  slots: AuthoredSlot[],
  items: Item[],
): Map<string, ParamReader> {
  const readers = new Map<string, ParamReader>();
  for (const slot of slots) {
    if (slot.type === "build_parameter") readers.set(slot.path, slot);
    else if (slot.type === "item_picker" && slot.path) {
      const tags = slot.tags?.length ? new Set(slot.tags) : null;
      const candidates = items
        .filter((item) =>
          tags
            ? (item.tags ?? []).some((tag) => tags.has(tag))
            : !!slot.filter && item.filter === slot.filter,
        )
        .map((item) => item.id);
      readers.set(slot.path, {
        type: "item_picker",
        id: slot.id,
        path: slot.path,
        candidates: new Set(candidates),
      });
    }
  }
  return readers;
}

export function paramSlotMaps(slots: AuthoredSlot[]) {
  const paramSlots = new Map<string, Authored<BuildParameterSlot>>();
  const paramSlotsById = new Map<string, Authored<BuildParameterSlot>>();
  for (const slot of slots) {
    if (slot.type === "build_parameter") {
      paramSlots.set(slot.path, slot);
      paramSlotsById.set(slot.id, slot);
    }
  }
  return { paramSlots, paramSlotsById };
}
