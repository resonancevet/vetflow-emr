import { and, eq, isNull } from "drizzle-orm";
import { problemList } from "@openpims/db";
import type { Database } from "@openpims/db/client";

export function diagnosisDate(value: Date | string | null | undefined): string {
  if (typeof value === "string") {
    const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1]!;
  }
  const date = value instanceof Date ? value : value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function parseDiagnosisProblems(diagnosis: string): string[] {
  return diagnosis
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:\d+[.)]\s*|[-*•]\s+)/, "").trim())
    .filter((line) => line.length > 0)
    .filter((line) => !isWellnessAssessment(line))
    .map((line) => line.slice(0, 500));
}

/** Wellness / NSF lines stay on the SOAP Assessment and do not become problems. */
export function isWellnessAssessment(text: string): boolean {
  const key = normalizeDescription(text);
  if (!key) return false;
  return (
    /^((apparently|appears)\s+)?healthy(\s+(patient|animal|pet|dog|cat))?$/.test(key) ||
    /^(routine\s+|annual\s+)?wellness(\s+exam)?$/.test(key) ||
    /^(nsf|nan|wnl)$/.test(key) ||
    /^no significant findings?$/.test(key) ||
    /^within normal limits$/.test(key) ||
    /^normal( physical)? exam$/.test(key) ||
    /^no abnormalities noted$/.test(key) ||
    /^(pe|exam|physical exam)\s+wnl$/.test(key) ||
    /^healthy\s*[,/–—-]\s*(nsf|nan|wnl|wellness( exam)?)$/.test(key)
  );
}

function normalizeDescription(text: string): string {
  return text.trim().replace(/\s+/g, " ").replace(/\.+$/, "").toLowerCase();
}

type ExistingProblem = {
  id: string;
  description: string;
  status: string | null;
};

async function loadExistingProblems(
  db: Database,
  input: { practiceId: string; patientId: string }
): Promise<ExistingProblem[]> {
  return db
    .select({
      id: problemList.id,
      description: problemList.description,
      status: problemList.status,
    })
    .from(problemList)
    .where(
      and(
        eq(problemList.patientId, input.patientId),
        eq(problemList.practiceId, input.practiceId),
        isNull(problemList.deletedAt)
      )
    );
}

/**
 * Create active problem-list rows from SOAP Assessment lines.
 *
 * When `previousAssessment` is provided (SOAP update), only lines that are
 * new relative to that prior text are considered. A one-line rename
 * (exactly one removed + one added) updates the matching active problem in
 * place instead of inserting a duplicate.
 */
export async function addProblemsFromDiagnosis(
  db: Database,
  input: {
    practiceId: string;
    patientId: string;
    assessment?: string | null;
    /** Prior assessment text when updating an existing SOAP note. */
    previousAssessment?: string | null;
    onsetDate?: string | null;
  }
) {
  const descriptions = parseDiagnosisProblems(input.assessment ?? "");
  if (descriptions.length === 0) return;

  const isUpdate = input.previousAssessment !== undefined;
  const previousDescriptions = isUpdate
    ? parseDiagnosisProblems(input.previousAssessment ?? "")
    : null;
  const previousKeys = previousDescriptions
    ? new Set(previousDescriptions.map((d) => normalizeDescription(d)))
    : null;
  const currentKeys = new Set(descriptions.map((d) => normalizeDescription(d)));

  const addedDescriptions =
    previousKeys == null
      ? descriptions
      : descriptions.filter((d) => !previousKeys.has(normalizeDescription(d)));

  const removedDescriptions =
    previousDescriptions == null
      ? []
      : previousDescriptions.filter(
          (d) => !currentKeys.has(normalizeDescription(d))
        );

  // Single-line diagnosis rewrite: update the existing active row in place.
  if (
    isUpdate &&
    removedDescriptions.length === 1 &&
    addedDescriptions.length === 1
  ) {
    const oldKey = normalizeDescription(removedDescriptions[0]!);
    const newDescription = addedDescriptions[0]!;
    const existing = await loadExistingProblems(db, input);
    const match = existing.find(
      (problem) =>
        problem.status !== "resolved" &&
        normalizeDescription(problem.description) === oldKey
    );
    if (match) {
      await db
        .update(problemList)
        .set({ description: newDescription })
        .where(
          and(
            eq(problemList.id, match.id),
            eq(problemList.practiceId, input.practiceId),
            isNull(problemList.deletedAt)
          )
        );
      return;
    }
  }

  if (addedDescriptions.length === 0) return;

  const existing = await loadExistingProblems(db, input);
  const activeKeys = new Set(
    existing
      .filter((problem) => problem.status !== "resolved")
      .map((problem) => normalizeDescription(problem.description))
  );

  const onsetDate = input.onsetDate || diagnosisDate(new Date());
  const toInsert: Array<{
    practiceId: string;
    patientId: string;
    description: string;
    status: "active";
    onsetDate: string;
  }> = [];
  const seen = new Set<string>();

  for (const description of addedDescriptions) {
    const key = normalizeDescription(description);
    if (!key || seen.has(key) || activeKeys.has(key)) continue;
    seen.add(key);
    toInsert.push({
      practiceId: input.practiceId,
      patientId: input.patientId,
      description,
      status: "active",
      onsetDate,
    });
  }

  if (toInsert.length > 0) {
    await db.insert(problemList).values(toInsert);
  }
}
