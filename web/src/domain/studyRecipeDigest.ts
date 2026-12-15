import { hashText } from "./semantic";
import type { StudyRequest } from "./optionStudy";

/** Correlate ordered local recipes. Not an authorization or portable receipt. */
export function studyRecipeDigest(request: StudyRequest): string {
  return hashText(JSON.stringify(request));
}
