import type { ProblemKind } from "./types";

/** A failure that says what kind it is, so the extension can tell a screen that needs a
 *  person (sign-in, access, pop-up, hidden window) from a hiccup that will pass. */
export class PageProblem extends Error {
  constructor(public kind: ProblemKind, message: string, public itemId?: string) { super(message); }
}
export const problemKind = (error: unknown): ProblemKind | undefined => (error instanceof PageProblem ? error.kind : undefined);
