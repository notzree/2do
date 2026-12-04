import type { CoreKind } from "./core-type.ts";

export const classificationThreshold = 0.5;
export interface ClassificationCandidate {
  typeId: string;
  instructions: string;
}
export interface ClassificationInput {
  id: string;
  kind: CoreKind;
  rawInput: string;
  candidates: readonly ClassificationCandidate[];
}
export interface ClassificationResult {
  id: string;
  scores: Readonly<Record<string, number>>;
}
export interface CoreClassifier {
  classify(
    inputs: readonly ClassificationInput[],
    signal?: AbortSignal,
  ): Promise<readonly ClassificationResult[]>;
}

/** Preserve registration order on a tie and allow a result with no winner. */
export function selectSubtype(ids: readonly string[], scores: ClassificationResult["scores"]) {
  let highest = classificationThreshold;
  let winner: string | undefined;
  for (const id of ids) {
    if (scores[id] > highest) {
      highest = scores[id];
      winner = id;
    }
  }
  return winner;
}
