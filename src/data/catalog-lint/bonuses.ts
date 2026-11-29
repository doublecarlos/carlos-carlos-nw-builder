// Bonus checks: formulas, grant shape, conditions, stats, and how items attach bonuses and rank
// tiers.

import type { Schema, AuthoredSlot } from "../../types";
import { sharedInputsOf, withInputDefs } from "../../engine/shared-inputs";
import { checkInputDefs } from "./inputs";
import { checkConditions, inputNames, occurrenceTargets } from "./conditions";
import { paramReaders, paramSlotMaps } from "./params";
import { reporter, statChecks } from "./stats";
import {
  type FormulaSite,
  type NamedScope,
  type FormulaVocabulary,
  lintFormula,
  splitNamed,
  parseFormula,
  isFormulaName,
  inputFormulaClashes,
  namedCycles,
  ownerScope,
  formulaSites,
  scalerFormula,
  perSourceScaleWarning,
  stepsProblem,
  stepsRangeWarning,
} from "../../engine/formula";
import type { WithInputDefs } from "../../engine/shared-inputs";
import type { Bonus, Grant, Item, LintFinding } from "../../types";

/** One formula site: its shape, its text, and every id, path and input it reads. Input names
 *  it reads (`$name` in `scope`) are added to `readInputs`. */
function checkFormulaSite(
  site: FormulaSite,
  bonus: WithInputDefs<Bonus>,
  scope: NamedScope,
  vocabulary: FormulaVocabulary,
  report: (level: "error" | "warn", message: string) => void,
  readInputs: Set<string>,
) {
  const { ref, where } = site;
  if (!ref || typeof ref !== "object" || typeof ref.formula !== "string") {
    report("error", `${where}: needs a "formula" string`);
    return;
  }
  if (
    ref.label !== undefined &&
    (typeof ref.label !== "string" || !ref.label.trim())
  )
    report("error", `${where}: label must be a non-empty string`);

  for (const issue of lintFormula(ref.formula, bonus, vocabulary))
    report(
      issue.level,
      issue.syntax
        ? `${where}: ${issue.message} (column ${issue.start + 1} of "${ref.formula}")`
        : `${where}: ${issue.message}`,
    );
  for (const name of splitNamed(parseFormula(ref.formula).reads, scope).inputs)
    readInputs.add(name);
}

/** Every formula `bonus` declares or uses, plus reference cycles among its named formulas and
 *  names it declares both as a formula and as an input. */
export function checkBonusFormulas(
  bonus: WithInputDefs<Bonus>,
  vocabulary: FormulaVocabulary,
  report: (level: "error" | "warn", message: string) => void,
  readInputs: Set<string>,
) {
  const named = bonus.formulas ?? {};
  for (const name of Object.keys(named)) {
    if (!isFormulaName(name))
      report(
        "error",
        `formula "${name}": a name is a letter or _ then letters, digits or _`,
      );
  }
  for (const name of inputFormulaClashes(bonus))
    report(
      "error",
      `formula "${name}": "$${name}" is also an input of this bonus; rename the formula`,
    );
  for (const cycle of namedCycles(named))
    report(
      "error",
      `formulas refer to each other in a loop: ${cycle.map((name) => `$${name}`).join(" → ")}`,
    );
  const scope = ownerScope(bonus);
  for (const site of formulaSites(bonus))
    checkFormulaSite(site, bonus, scope, vocabulary, report, readInputs);
}

/** A grant's tier ladder and the fields that shape how it is scaled or counted. */
export function checkGrantShape(
  grant: Grant,
  label: string,
  bonus: WithInputDefs<Bonus>,
  report: (level: "error" | "warn", message: string) => void,
) {
  const legacy = (grant as { scaledBy?: unknown }).scaledBy;
  if (legacy !== undefined)
    report(
      "error",
      `${label}: "scaledBy" is not read; use "scale": { "formula": ${JSON.stringify(scalerFormula(String(legacy)))} }`,
    );
  if (grant.tierBy && !grant.tiers)
    report("warn", `${label}: tierBy does nothing without tiers`);

  if (grant.tiers) {
    const seen = new Set<number>();
    grant.tiers.forEach((tier, index) => {
      if (typeof tier.atLeast !== "number" || !Number.isFinite(tier.atLeast)) {
        report(
          "error",
          `${label} tier ${index + 1}: needs a numeric "atLeast" (a tier is { atLeast, stats }); the tier never applies`,
        );
        return;
      }
      if (seen.has(tier.atLeast))
        report(
          "error",
          `${label}: two tiers start at ${tier.atLeast}; only one can apply`,
        );
      seen.add(tier.atLeast);
    });
    const lowest = Math.min(...seen);
    if (!grant.tierBy && seen.size && lowest > 1)
      report(
        "warn",
        `${label}: the lowest tier starts at ${lowest} occurrences, so fewer grant nothing`,
      );
  }

  const perSource =
    grant.scale && perSourceScaleWarning(grant.scale.formula, bonus);
  if (perSource) report("warn", `${label}: ${perSource}`);

  const steps = grant.scale?.steps;
  if (steps !== undefined) {
    if (grant.tiers || grant.variants || grant.problem)
      report(
        "warn",
        `${label}: scale steps lay out a flat payload; this grant shows none`,
      );
    const problem = stepsProblem(steps, grant.scale!.formula, bonus);
    const range = problem ? null : stepsRangeWarning(steps, bonus);
    if (problem) report("error", `${label}: ${problem}`);
    if (range) report("warn", `${label}: ${range}`);
  }
}

/**
 * A bonus definition that no item attaches to can never grant anything, and the only symptom
 * is its absence in game.
 */
export function validateBonusAttachments(
  items: Item[],
  bonuses: Bonus[],
): LintFinding[] {
  const attached = new Set<string>();
  for (const item of items) {
    for (const bonusId of item.bonuses ?? []) attached.add(bonusId);
  }
  return bonuses
    .filter((bonus) => bonus.id && !attached.has(bonus.id))
    .map((bonus) => ({
      level: "warn" as const,
      kind: "bonus" as const,
      name: bonus.id,
      message: "not attached to any item",
    }));
}

/**
 * A bonus whose tiers count its own occurrences reads an inline-repeating carrier's count as a
 * rank. A second carrier would add to that rank, so a bonus carried both ways is flagged.
 */
export function validateRankTiers(
  items: Item[],
  bonuses: Bonus[],
): LintFinding[] {
  const carriers = new Map<string, Item[]>();
  for (const item of items) {
    for (const bonusId of item.bonuses ?? []) {
      const list = carriers.get(bonusId);
      if (list) list.push(item);
      else carriers.set(bonusId, [item]);
    }
  }
  return bonuses.flatMap((bonus) => {
    const countsSelf = (bonus.grants ?? []).some(
      (grant) => grant.tiers && !grant.tierBy,
    );
    const carried = carriers.get(bonus.id) ?? [];
    const ranked = carried.find((item) => item.inlineRepetition);
    if (!countsSelf || !ranked || carried.length < 2) return [];
    const others = carried.filter((item) => item !== ranked);
    return [
      {
        level: "warn" as const,
        kind: "bonus" as const,
        name: bonus.id,
        message: `tiers count this bonus's occurrences, which "${ranked.id}" sets by its repetitions, but "${others[0].id}" carries it too and adds to that count`,
      },
    ];
  });
}

/** Per-bonus checks: input defs, formulas, grant shape, conditions and stats. */
export function validateBonuses(
  items: Item[],
  bonuses: Bonus[],
  schema: Schema,
  slots: AuthoredSlot[],
): LintFinding[] {
  const findings: LintFinding[] = [];
  const report = reporter(findings);
  const { checkStats, checkDynamicStats } = statChecks(schema, report);
  const { paramSlots, paramSlotsById } = paramSlotMaps(slots);
  const readers = paramReaders(slots, items);
  const sharedInputs = sharedInputsOf(slots);
  const bonusIds = new Set(bonuses.map((bonus) => bonus.id));
  const formulaVocabulary = (): FormulaVocabulary => ({
    params: paramSlots,
    bonusIds,
    itemIds: new Set(items.map((item) => item.id)),
    tags: new Set(items.flatMap((item) => item.tags ?? [])),
  });

  let vocabulary: FormulaVocabulary | undefined;
  for (const bonus of bonuses) {
    if (!bonus.id) {
      report("error", "a bonus has no id");
      continue;
    }
    const bonusReport = (level: "error" | "warn", message: string) =>
      report(level, message, bonus.id, "bonus");
    checkInputDefs(bonus.inputs ?? {}, paramSlotsById, bonusReport);
    const owner = withInputDefs(bonus, sharedInputs);
    const inputs = owner.inputs;
    const readInputs = new Set<string>();
    if (bonus.formulas || formulaSites(bonus).length) {
      vocabulary ??= formulaVocabulary();
      checkBonusFormulas(owner, vocabulary, bonusReport, readInputs);
    }
    bonus.grants?.forEach((grant, index) => {
      const label = `grant ${index + 1}`;
      checkGrantShape(grant, label, owner, bonusReport);
      checkConditions(grant.when, label, bonusReport, readers, inputs);
      inputNames(grant.when, readInputs);
      for (const variant of grant.variants ?? []) {
        checkConditions(
          variant.when,
          `${label} variant`,
          bonusReport,
          readers,
          inputs,
        );
        inputNames(variant.when, readInputs);
      }
      checkStats(grant.stats, label, bonus.id, "bonus");
      checkDynamicStats(
        grant.dynamicStats,
        `${label} dynamicStats`,
        bonus.id,
        "bonus",
      );
      for (const tier of grant.tiers ?? []) {
        checkStats(tier.stats, `${label} tier`, bonus.id, "bonus");
      }
      for (const variant of grant.variants ?? []) {
        checkDynamicStats(
          variant.dynamicStats,
          `${label} variant dynamicStats`,
          bonus.id,
          "bonus",
        );
      }

      const targets: string[] = [];
      occurrenceTargets(grant.when, targets);
      for (const variant of grant.variants ?? [])
        occurrenceTargets(variant.when, targets);
      for (const target of new Set(targets)) {
        if (target === bonus.id) {
          report(
            "warn",
            `${label}: bonusOccurrences names this bonus itself; omit "bonus"`,
            bonus.id,
            "bonus",
          );
        } else if (!bonusIds.has(target)) {
          report(
            "error",
            `${label}: bonusOccurrences names "${target}", which does not exist`,
            bonus.id,
            "bonus",
          );
        }
      }
    });
    for (const name of Object.keys(inputs)) {
      if (!readInputs.has(name))
        bonusReport(
          "warn",
          `input "${name}" is never read by a condition or formula`,
        );
    }
  }

  return findings;
}
