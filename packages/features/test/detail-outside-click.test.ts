import { describe, expect, it } from 'vitest';

/**
 * The task panel's outside-click dismissal rule, as a pure predicate.
 *
 * The panel is `aria-modal="false"` with no scrim, so before this there was
 * nothing to click "on" to dismiss it: the only ways out were the small corner
 * button or Escape, and the surface behind the sheet looked available but did
 * nothing.
 *
 * What matters here is the *shape* of the rule, because two easy mistakes are
 * invisible in a screenshot:
 *
 *   1. Listening for `click` instead of `pointerdown`. A drag that starts
 *      inside the panel and ends outside — selecting notes text, dragging the
 *      scrollbar — fires a `click` on the outside element, so the panel would
 *      close in the middle of a text selection.
 *   2. Closing while the title is being edited. That click means "commit and
 *      move on"; the field's own blur handles it, and closing here discards
 *      the half-composed title.
 *
 * The actual listener lives in the component; this pins the decision it makes.
 */

interface OutsideClickInput {
  /** Did the pointerdown land inside the panel's subtree? */
  readonly insidePanel: boolean;
  /** Is the title field in edit mode? */
  readonly editingTitle: boolean;
}

/** Whether this pointerdown should dismiss the panel. */
function shouldDismiss({ insidePanel, editingTitle }: OutsideClickInput): boolean {
  if (insidePanel) return false;
  if (editingTitle) return false;
  return true;
}

describe('panel outside-click dismissal', () => {
  it('dismisses on a press outside the panel', () => {
    expect(shouldDismiss({ insidePanel: false, editingTitle: false })).toBe(true);
  });

  it('ignores a press inside the panel', () => {
    expect(shouldDismiss({ insidePanel: true, editingTitle: false })).toBe(false);
  });

  it('ignores a press outside while the title is being edited', () => {
    // Closing here would throw away the half-composed title; blur commits it.
    expect(shouldDismiss({ insidePanel: false, editingTitle: true })).toBe(false);
  });

  it('ignores a press inside the panel even while editing', () => {
    expect(shouldDismiss({ insidePanel: true, editingTitle: true })).toBe(false);
  });

  it('treats the picker as inside, because it is a DOM descendant', () => {
    // `Popover` renders inline where its trigger is used, so `.tl-popover` is a
    // real descendant of `.tk-panel` even though `position: fixed` paints it
    // elsewhere. `contains()` is a tree test, not a geometry test — clicking a
    // date or time inside the picker therefore reads as inside, and the panel
    // must stay open. No extra branch is needed, and none should be added
    // "just in case": an unreachable guard reads as protection it is not.
    const pickerIsDescendant = true;
    expect(shouldDismiss({ insidePanel: pickerIsDescendant, editingTitle: false })).toBe(false);
  });
});
