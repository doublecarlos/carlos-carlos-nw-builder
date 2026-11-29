// Shared `when` checks and walkers, used by bonus grants, slot availability and param readers.

import type {
  ParamCondition,
  InputCondition,
  InputDef,
  ConditionWhen,
  FormulaCondition,
} from "../../types";
import { isListValue } from "../../lib/param-options";
import type { ParamReader } from "./params";

const CONDITION_KEYS = new Set([
  "toggle",
  "role",
  "class",
  "damageType",
  "duration",
  "enemies",
  "bonusOccurrences",
  "equipped",
  "param",
  "input",
  "formula",
  "all",
  "any",
  "not",
]);

// A `param` condition addressing one of these paths duplicates a dedicated leaf that already
// exists for it -- not wrong (conditions.ts happily evaluates either), but worth steering
// authors toward the leaf that reads better and is what every shipped bonus already uses.
export const DEDICATED_LEAF_FOR_PATH: Record<string, string> = {
  role: "role",
  class: "class",
  damageType: "damageType",
  duration: "duration",
  enemies: "enemies",
};

function checkParamCondition(
  spec: ParamCondition | undefined,
  path: string,
  report: (level: "error" | "warn", message: string) => void,
  paramSlots: ReadonlyMap<string, ParamReader>,
) {
  if (!spec || typeof spec !== "object" || !spec.key) {
    report("error", `${path}: param condition has no "key"`);
    return;
  }

  const dedicated =
    DEDICATED_LEAF_FOR_PATH[spec.key] ??
    (spec.key.startsWith("toggles.") ? "toggle" : null);
  if (dedicated) {
    report(
      "warn",
      `${path}: param "${spec.key}" has a dedicated "${dedicated}" condition; prefer that`,
    );
  }

  const slot = paramSlots.get(spec.key);
  if (!slot) {
    // conditions.ts's param leaf fails closed on an unresolvable key, same as an unknown
    // condition key -- the bonus would silently never apply.
    report(
      "error",
      `${path}: param "${spec.key}" is not a build_parameter's or item_picker's path; the condition can never be active`,
    );
    return;
  }

  // A picker feeds the id of the item it holds, so the leaf compares item ids.
  if (slot.type === "item_picker") {
    if (spec.equals === undefined) {
      report(
        "error",
        `${path}: param "${spec.key}" is fed by item picker ${slot.id}; use "equals" with item ids`,
      );
      return;
    }
    for (const value of Array.isArray(spec.equals)
      ? spec.equals
      : [spec.equals]) {
      if (!slot.candidates.has(value))
        report(
          "error",
          `${path}: param "${spec.key}" equals "${value}", which is not one of ${slot.id}'s items`,
        );
    }
    return;
  }

  if (slot.sharedInput) {
    report(
      "error",
      `${path}: param "${spec.key}" is a shared input; declare it in the bonus's inputs and read it with an "input" condition`,
    );
    return;
  }

  const numeric = slot.paramType === "number" || slot.paramType === "percent";
  if (
    numeric &&
    spec.atLeast === undefined &&
    spec.below === undefined &&
    spec.exactly === undefined
  ) {
    report(
      "error",
      `${path}: param "${spec.key}" is a number; use atLeast/below/exactly`,
    );
  } else if (slot.paramType === "boolean" && spec.is === undefined) {
    report("error", `${path}: param "${spec.key}" is a boolean; use "is"`);
  } else if (slot.paramType === "list" && spec.equals === undefined) {
    report("error", `${path}: param "${spec.key}" is a list; use "equals"`);
  }

  if (slot.paramType === "list" && spec.equals !== undefined) {
    for (const value of Array.isArray(spec.equals)
      ? spec.equals
      : [spec.equals]) {
      if (!isListValue(slot, value)) {
        report(
          "error",
          `${path}: param "${spec.key}" equals "${value}", which is not one of its declared options`,
        );
      }
    }
  }
}

function checkInputCondition(
  spec: InputCondition | undefined,
  path: string,
  report: (level: "error" | "warn", message: string) => void,
  inputs: Record<string, InputDef>,
) {
  if (!spec || typeof spec !== "object" || !spec.key) {
    report("error", `${path}: input condition has no "key"`);
    return;
  }
  const def = Object.hasOwn(inputs, spec.key) ? inputs[spec.key] : null;
  if (!def) {
    report(
      "error",
      `${path}: input "${spec.key}" is not declared by this bonus; the condition can never be active`,
    );
    return;
  }
  const ranged =
    spec.atLeast !== undefined ||
    spec.below !== undefined ||
    spec.exactly !== undefined;
  if (def.type === "boolean" && (spec.is === undefined || ranged))
    report("error", `${path}: input "${spec.key}" is a boolean; use "is"`);
  else if (def.type !== "boolean" && (!ranged || spec.is !== undefined))
    report(
      "error",
      `${path}: input "${spec.key}" is a number; use atLeast/below/exactly`,
    );
}

export function checkConditions(
  when: ConditionWhen | undefined,
  path: string,
  report: (level: "error" | "warn", message: string) => void,
  paramSlots: ReadonlyMap<string, ParamReader>,
  inputs: Record<string, InputDef> = {},
) {
  if (!when || typeof when !== "object") return;
  for (const [key, spec] of Object.entries(when)) {
    if (!CONDITION_KEYS.has(key)) {
      // conditions.ts fails closed on an unknown key, so this would silently never apply.
      report(
        "error",
        `${path}: unknown condition "${key}"; the bonus can never be active`,
      );
      continue;
    }
    if (key === "all" || key === "any") {
      if (Array.isArray(spec))
        spec.forEach((sub) =>
          checkConditions(sub, path, report, paramSlots, inputs),
        );
      else report("error", `${path}: "${key}" must be a list`);
    } else if (key === "not") {
      checkConditions(spec as ConditionWhen, path, report, paramSlots, inputs);
    } else if (key === "param") {
      checkParamCondition(spec as ParamCondition, path, report, paramSlots);
    } else if (key === "input") {
      checkInputCondition(spec as InputCondition, path, report, inputs);
    } else if (key === "equipped") {
      const s = spec as { tag?: unknown; item?: unknown } | null;
      // conditions.ts reads only `tag` then, so the item would be ignored without a trace.
      if (s && typeof s === "object" && s.tag != null && s.item != null)
        report(
          "error",
          `${path}: equipped condition sets both "tag" and "item"; it matches one of them`,
        );
    } else if (key === "formula") {
      // The formula itself is checked with the bonus's other formula sites.
      const s = spec as FormulaCondition;
      if (
        s &&
        typeof s === "object" &&
        s.atLeast === undefined &&
        s.below === undefined &&
        s.exactly === undefined
      )
        report(
          "error",
          `${path}: formula condition needs atLeast/below/exactly`,
        );
    }
  }
}

/** Every param path a condition reads, flattened out of its combinators: the `param` leaf's
 * `key` plus the dedicated leaves that are really a param under another name. */
export function conditionPaths(
  when: ConditionWhen | undefined,
  out: Set<string>,
) {
  if (!when || typeof when !== "object") return;
  for (const [key, spec] of Object.entries(when)) {
    if (key === "all" || key === "any") {
      if (Array.isArray(spec))
        for (const sub of spec) conditionPaths(sub as ConditionWhen, out);
    } else if (key === "not") {
      conditionPaths(spec as ConditionWhen, out);
    } else if (key === "param") {
      const paramKey = (spec as ParamCondition)?.key;
      if (paramKey) out.add(paramKey);
    } else if (key === "toggle") {
      for (const name of Array.isArray(spec) ? spec : [spec])
        out.add(`toggles.${name}`);
    } else if (DEDICATED_LEAF_FOR_PATH[key] === key) {
      // `role`/`class`/`damageType`/`duration`/`enemies`: leaves whose name *is* the path they
      // read, so the key doubles as the param path. The `toggle` leaf above is the one that
      // isn't, hence its own branch.
      out.add(key);
    }
  }
}

/** Every input name a `when`'s input leaves read, flattened out of its combinators. */
export function inputNames(when: ConditionWhen | undefined, out: Set<string>) {
  if (!when || typeof when !== "object") return;
  if (when.input?.key) out.add(when.input.key);
  for (const sub of [...(when.all ?? []), ...(when.any ?? [])])
    inputNames(sub, out);
  inputNames(when.not, out);
}

/** Every bonus id a `when`'s occurrence leaves name, flattened out of its combinators. */
export function occurrenceTargets(
  when: ConditionWhen | undefined,
  out: string[],
) {
  if (!when || typeof when !== "object") return;
  const named = when.bonusOccurrences?.bonus;
  if (named !== undefined) out.push(named);
  for (const sub of [...(when.all ?? []), ...(when.any ?? [])])
    occurrenceTargets(sub, out);
  occurrenceTargets(when.not, out);
}

/** Every leaf of a `when`, combinators flattened. */
export function eachLeaf(
  when: ConditionWhen | undefined,
  visit: (key: string, spec: unknown) => void,
) {
  if (!when || typeof when !== "object") return;
  for (const [key, spec] of Object.entries(when)) {
    if (key === "all" || key === "any") {
      if (Array.isArray(spec))
        for (const sub of spec) eachLeaf(sub as ConditionWhen, visit);
    } else if (key === "not") eachLeaf(spec as ConditionWhen, visit);
    else visit(key, spec);
  }
}
