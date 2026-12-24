"use client";

import css from "./views.module.css";

/** Under the toolbar: the filter in words, and what this person should know about the view. */
export function ViewNotes({ says, onFilter, skippedArr, inView, missing }: {
  /** The filter as a sentence, or "". */
  says: string;
  onFilter: () => void;
  /** An ARR condition is on that this person's role can't use. */
  skippedArr: boolean;
  /** A saved view is open. */
  inView: boolean;
  /** The link names a view this person can't open. */
  missing: boolean;
}) {
  if (!says && !skippedArr && !missing) return null;
  return (
    <div className={css.notes}>
      {missing && <p role="status">This view was deleted or isn't shared with you.</p>}
      {says && <button type="button" className={css.says} onClick={onFilter}>{says}</button>}
      {skippedArr && <p role="status">Your role can't see ARR, so {inView ? "this view's" : "the"} ARR filter is skipped.</p>}
    </div>
  );
}
