// What leaving layers out of the composed data files costs: the lint findings the exported
// catalog has that the catalog on screen does not. A layer kept out can still be what a shared
// entry relies on, and the export is where that would ship broken.
import * as catalog from "../data/catalog";
import * as catalogLint from "../data/catalog-lint";
import type { LintFinding } from "../types";

type Composed = ReturnType<typeof catalog.compose>;

function lint(composed: Composed): LintFinding[] {
  return catalogLint.validate(
    composed.items,
    composed.bonuses,
    undefined,
    composed.sectionPresets,
    composed.slots,
    composed.sections,
    composed.filters,
    undefined,
    composed.tags,
  );
}

const findingKey = (finding: LintFinding) =>
  [finding.level, finding.kind, finding.name ?? "", finding.message].join("|");

/** Findings in `exported` that `full` does not have, in `exported`'s order. */
export function exclusionFindings(
  full: Composed,
  exported: Composed,
): LintFinding[] {
  const known = new Set(lint(full).map(findingKey));
  return lint(exported).filter((finding) => !known.has(findingKey(finding)));
}
