// Input definition, control and bounds checks shared by bonus inputs, build parameters and
// presets.

import { canStep, bonusStatConfigs } from "../../engine/inputs";
import type {
  InputDecl,
  Authored,
  BuildParameterSlot,
  SharedInputRef,
  InputDef,
  BonusValues,
  Bonus,
} from "../../types";
import { isSharedRef } from "../../engine/shared-inputs";
import { outOfRangeErrorMessage } from "../../lib/format";

const INPUT_TYPES = new Set(["boolean", "number", "percent"]);

const NUMBER_CONTROLS = new Set(["stepper", "field"]);

/** A declared `control` is a known one, and a stepper has a bounded number to step. Shared by
 *  bonus inputs and build parameters. */
export function controlProblem(
  value: { type: string; min?: number; max?: number; control?: unknown },
  label: string,
): string | null {
  if (value.control === undefined) return null;
  if (!NUMBER_CONTROLS.has(value.control as string))
    return `${label}: control must be "stepper" or "field"`;
  if (value.control === "stepper" && !canStep(value))
    return `${label}: a stepper needs a number with both min and max`;
  return null;
}

const INPUT_NAME = /^[a-zA-Z_]\w*$/;

/** A bonus's input declarations: a valid name and type, a boolean default on a boolean, and
 *  bounds on a number or percent. A reference names a shared input and nothing else. */
export function checkInputDefs(
  inputs: Record<string, InputDecl>,
  paramSlotsById: ReadonlyMap<string, Authored<BuildParameterSlot>>,
  report: (level: "error" | "warn", message: string) => void,
) {
  for (const [name, def] of Object.entries(inputs)) {
    const label = `input "${name}"`;
    if (!INPUT_NAME.test(name))
      report(
        "error",
        `${label}: a name is a letter or _ then letters, digits or _`,
      );
    if (isSharedRef(def)) {
      const problem = sharedRefProblem(def, paramSlotsById);
      if (problem) report("error", `${label}: ${problem}`);
      continue;
    }
    if (!def || typeof def !== "object" || !INPUT_TYPES.has(def.type)) {
      report("error", `${label}: type must be boolean, number or percent`);
      continue;
    }
    const control = controlProblem(def, label);
    if (control) report("error", control);
    if (def.valueLabels !== undefined)
      report(
        "error",
        `${label}: value labels belong on a shared input's slot, not a bonus's own input`,
      );
    if (def.type === "boolean") {
      if (typeof def.default !== "boolean")
        report("error", `${label}: a boolean's default is true or false`);
      continue;
    }
    const problem = checkBounds(
      { min: def.min, max: def.max, default: def.default },
      label,
    );
    if (problem) report("error", problem);
  }
}

/** What is wrong with a reference to a shared input, or null. */
function sharedRefProblem(
  ref: SharedInputRef,
  paramSlotsById: ReadonlyMap<string, Authored<BuildParameterSlot>>,
): string | null {
  const extra = Object.keys(ref).filter((key) => key !== "shared");
  if (extra.length)
    return `a reference to a shared input takes no other field (${extra.join(", ")})`;
  if (typeof ref.shared !== "string" || !ref.shared)
    return `"shared" names a shared input's slot id`;
  const slot = paramSlotsById.get(ref.shared);
  if (!slot) return `"${ref.shared}" is not a build_parameter slot`;
  if (!slot.sharedInput)
    return `"${ref.shared}" is not a shared input; flag the slot with sharedInput`;
  return null;
}

/**
 * Lint every `build_parameter` slot's `path` (empty, duplicated -- two slots silently fighting
 * over one value -- or shadowing a `BuildContext` field outright), every `point_assignment`
 * slot's `filter`, and every `item_picker` slot's `filter`/`tags` selector. Standalone from
 * `validate()` below since it needs only the slot list, not a composed catalog.
 */
/** The load check every bounded declaration shares: `min`, `max` and `default` are finite
 * numbers and `min <= default <= max`. Returns the problem, labeled with `label`, or null. */
export function checkBounds(
  config: { min: unknown; max: unknown; default: unknown },
  label: string,
): string | null {
  const { min, max, default: def } = config;
  if (
    typeof min !== "number" ||
    typeof max !== "number" ||
    typeof def !== "number" ||
    ![min, max, def].every(Number.isFinite)
  )
    return `${label} has a non-numeric min/max/default`;
  if (min > max || def < min || def > max)
    return outOfRangeErrorMessage(`${label} default`, def, min, max);
  return null;
}

/** What is wrong with `value` as `def`'s value, or null. */
function inputValueProblem(def: InputDef, value: unknown): string | null {
  if (def.type === "boolean")
    return typeof value === "boolean" ? null : "takes true or false";
  return typeof value === "number" && Number.isFinite(value)
    ? null
    : "takes a number";
}

/**
 * What is wrong with a `bonusValues` payload (a preset's, or a replacement's seeds) against the
 * catalog: a bonus that does not exist, a stat none of its grants make dynamic, an input it
 * does not declare, or a value that does not fit its input. Each would be dropped or misread
 * once written into a build.
 */
export function bonusValuesProblems(
  bonusValues: Record<string, BonusValues> | undefined,
  bonusById: ReadonlyMap<string, Bonus>,
): string[] {
  const out: string[] = [];
  for (const [bonusId, values] of Object.entries(bonusValues ?? {})) {
    const bonus = bonusById.get(bonusId);
    if (!bonus) {
      out.push(`bonusValues names "${bonusId}", which is not a bonus`);
      continue;
    }
    const stats = new Set(bonusStatConfigs(bonus).map((config) => config.stat));
    for (const stat of Object.keys(values.stat ?? {}))
      if (!stats.has(stat))
        out.push(
          `bonusValues "${bonusId}": "${stat}" is not one of its dynamic stats`,
        );
    for (const [name, value] of Object.entries(values.input ?? {})) {
      const def = bonus.inputs?.[name];
      const problem = !def
        ? "is not an input of it"
        : isSharedRef(def)
          ? "is a shared input, stored on the build rather than the bonus"
          : inputValueProblem(def, value);
      if (problem)
        out.push(`bonusValues "${bonusId}": input "${name}" ${problem}`);
    }
  }
  return out;
}
