import { beforeEach, describe, expect, it } from 'vitest';
import { i18n, initI18n } from '@kairos/ui';
import { panelOwnsCancel, resetCopy, resetLossLine } from '../src/data/DataTransferPanel';

/**
 * The reset button deletes every row, so its wording is a correctness concern,
 * not copy polish: it must never imply it removes only the demo. The copy now
 * lives in the `misc` catalog, so these assertions read it through the same
 * translator the panel uses (English locale, the source-of-truth catalog).
 */
beforeEach(() => {
  initI18n('en');
});

const tEn = () => i18n.getFixedT('en', 'misc');

describe('reset copy', () => {
  it('says it clears everything and never claims to remove only the demo', () => {
    const copy = resetCopy(tEn());
    const all = Object.values(copy).join('\n');
    // The honesty guarantees must survive any shortening of the copy: the
    // action removes everything (not "sample data"), and it is irreversible.
    expect(all).toMatch(/everything below is deleted/i);
    expect(all).toMatch(/including anything you added yourself/i);
    expect(all).toMatch(/cannot be undone/i);

    // The dishonest label the brief explicitly forbids.
    expect(all).not.toContain('Clear sample data');
    // "Sample data" may appear only to explain what the demo *was*, never as
    // the object of the delete. The button and confirmation must not contain it.
    expect(copy.trigger).not.toContain('sample data');
    expect(copy.confirmAction).not.toContain('sample data');
  });

  it('keeps the same promises in the Chinese catalog', () => {
    const copy = resetCopy(i18n.getFixedT('zh-CN', 'misc'));
    const all = Object.values(copy).join('\n');
    expect(all).toMatch(/全部删除/);
    expect(all).toMatch(/你自己添加的/);
    expect(all).toMatch(/无法撤销/);
    expect(copy.trigger).not.toContain('示例');
    expect(copy.confirmAction).not.toContain('示例');
  });

  it('describes the actual loss with live counts', () => {
    const en = resetLossLine(tEn(), { tasks: 17, lists: 4, events: 12 });
    // The counts are a bare clause now: the backup advice lives once, in the
    // section hint, instead of being repeated by the confirmation.
    expect(en).toBe('Deletes 17 tasks · 4 lists · 12 events');
    // Plural forms come from the catalog, not string concatenation.
    const one = resetLossLine(tEn(), { tasks: 1, lists: 1, events: 1 });
    expect(one).toContain('1 task · 1 list · 1 event');
  });
});

describe('panelOwnsCancel', () => {
  // The freeze this guards: the destructive confirmations are DOM children of
  // the panel's <dialog>, and React's `cancel` bubbles. Handling a confirm's
  // Esc as "close the panel" hides the still-`showModal()` confirm inside a
  // `display: none` ancestor — a 0×0 modal that leaves the whole document
  // inert. The window's native title bar keeps working, the content does not.
  const panel = { tag: 'dialog', cls: 'dt-panel' };
  const confirm = { tag: 'dialog', cls: 'dt-reset-dialog' };

  it('acts when the Esc came from the panel itself', () => {
    expect(panelOwnsCancel(panel, panel)).toBe(true);
  });

  it('ignores an Esc that bubbled up from a nested confirmation', () => {
    expect(panelOwnsCancel(confirm, panel)).toBe(false);
  });

  it('ignores an Esc from a descendant of the panel (inner control)', () => {
    expect(panelOwnsCancel({ tag: 'button' }, panel)).toBe(false);
  });

  it('is false when there is no target (never close on a malformed event)', () => {
    expect(panelOwnsCancel(null, panel)).toBe(false);
    expect(panelOwnsCancel(undefined, panel)).toBe(false);
  });
});
