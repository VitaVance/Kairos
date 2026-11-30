import type { ChipProps } from './components/Chip';

export * from './components/Button';
export * from './components/IconButton';
export * from './components/Checkbox';
export * from './components/Chip';
export * from './components/Badge';
export * from './components/Card';
export * from './components/SegmentedControl';
export * from './components/ViewSwitcherPill';
export * from './components/EmptyState';
export * from './components/TextField';
export * from './components/Popover';
export * from './components/CollapsibleSection';
export * from './components/ScrollArea';
export * from './icons';
export * from './themes/index';
// i18n lives in the ui package so feature packages can `useTranslation()` from
// a single dependency and share one runtime (see i18n/index.ts).
export * from './i18n/index';

export type ChipModel = ChipProps;

/** Quadrant keys — mirrored from core as a plain union to keep ui dependency-free. */
export type QuadrantKey =
  | 'urgent-important'
  | 'not-urgent-important'
  | 'urgent-not-important'
  | 'unimportant';

/** Quadrant → CSS variable pair, single source for matrix colors. */
export const QUADRANT_COLOR: Record<QuadrantKey, { color: string; tint: string }> = {
  'urgent-important': { color: 'var(--tl-quadrant-q1)', tint: 'var(--tl-quadrant-q1-tint)' },
  'not-urgent-important': { color: 'var(--tl-quadrant-q2)', tint: 'var(--tl-quadrant-q2-tint)' },
  'urgent-not-important': { color: 'var(--tl-quadrant-q3)', tint: 'var(--tl-quadrant-q3-tint)' },
  unimportant: { color: 'var(--tl-quadrant-q4)', tint: 'var(--tl-quadrant-q4-tint)' },
};
