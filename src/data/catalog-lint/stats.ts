// Stat checks shared by an item's own fields and a bonus grant's.

import type { LintFinding, Schema } from "../../types";
import { checkBounds } from "./inputs";

/** Reports one finding on an item or bonus. */
export type Report = (
  level: "error" | "warn",
  message: string,
  name?: string,
  kind?: "item" | "bonus",
) => void;

/** A `Report` that pushes onto `findings`. */
export const reporter =
  (findings: LintFinding[]): Report =>
  (level, message, name, kind = "item") =>
    findings.push({ level, message, name, kind });

/** The stat checks an item's own fields and a bonus grant's share. */
export function statChecks(schema: Schema, report: Report) {
  const statKeys = new Set(schema.statKeys);
  const percentKinds = new Set(["percent", "mult"]);
  const checkStats = (
    stats: Record<string, unknown> | undefined,
    label: string,
    name?: string,
    kind: "item" | "bonus" = "item",
  ) => {
    for (const [key, value] of Object.entries(stats ?? {})) {
      if (!statKeys.has(key)) {
        report(
          "error",
          `${label}: "${key}" is not a stat in the schema`,
          name,
          kind,
        );
        continue;
      }
      if (typeof value !== "number" || !Number.isFinite(value)) {
        report("error", `${label}: ${key} is not a finite number`, name, kind);
        continue;
      }
      // Percentages are decimals: 0.09 is 9%. Typing 9 means 900%, which is the single
      // easiest mistake to make in this data and impossible to spot in the totals.
      if (
        percentKinds.has(schema.statByKey[key]?.kind) &&
        Math.abs(value) > 1.5
      ) {
        report(
          "warn",
          `${label}: ${key} = ${value} means ${value * 100}%; this field takes decimals ` +
            "(0.09 is 9%)",
          name,
          kind,
        );
      }
    }
  };

  /** Shared by an item's own `dynamicStats` and a grant/variant's: the stat exists and its
   *  bounds pass `checkBounds`. */
  const checkDynamicStats = (
    configs:
      | { stat: string; min: unknown; max: unknown; default: unknown }[]
      | undefined,
    label: string,
    name?: string,
    kind: "item" | "bonus" = "item",
  ) => {
    for (const config of configs ?? []) {
      if (!statKeys.has(config.stat)) {
        report(
          "error",
          `${label} stat "${config.stat}" is not a stat`,
          name,
          kind,
        );
        continue;
      }
      const problem = checkBounds(config, `${label} "${config.stat}"`);
      if (problem) report("error", problem, name, kind);
    }
  };

  return { statKeys, checkStats, checkDynamicStats };
}
