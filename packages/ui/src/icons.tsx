import type { SVGProps } from 'react';

/**
 * The app's one icon set.
 *
 * ## Rules (docs/DESIGN-LANGUAGE.md §5.5)
 *
 * - **Geometry**: 24×24 grid, 1.7 stroke, round caps and joins. Every path is
 *   taken from [Lucide](https://lucide.dev) (ISC licence) rather than drawn by
 *   hand. Two hand-drawn gears were shipped before this rule existed and both
 *   read wrong at 18px — teeth need flat flanks, and that is not something to
 *   re-derive per icon.
 * - **Colour**: `currentColor` and nothing else. An icon takes its colour from
 *   the control around it, so hover/focus/disabled states need no icon rules.
 * - **Stroke width scales with the box** (below): a 16px icon drawn at 1.7
 *   looks bolder than a 24px one at the same weight, because the stroke is a
 *   fixed fraction of a smaller grid.
 * - **Accessibility**: `aria-hidden` always. The *control* carries the name
 *   (`aria-label` or visible text), never the svg.
 *
 * ## Adding an icon
 *
 * Copy the path data from Lucide's source, keep the 24 grid, and check it at
 * 14 / 16 / 18 / 24px in both themes. Do not invent a path.
 */
type IconProps = SVGProps<SVGSVGElement> & { size?: number };

/**
 * Stroke width per rendered size.
 *
 * The 1.7 default is calibrated for 18px. Scaling it inversely keeps the
 * *optical* weight constant: a 14px icon gets a slightly fatter relative
 * stroke, a 24px one slightly thinner.
 */
function strokeFor(size: number): number {
  if (size <= 14) return 1.9;
  if (size <= 16) return 1.8;
  if (size <= 18) return 1.7;
  return 1.6;
}

function Svg({ size = 18, strokeWidth, children, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth ?? strokeFor(size)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

/* ---------------------------------------------------------------------------
 * Navigation
 * ------------------------------------------------------------------------- */

export const InboxIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M22 12h-6l-2 3h-4l-2-3H2" />
    <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
  </Svg>
);

export const CalendarIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M8 2v4M16 2v4" />
    <rect width="18" height="18" x="3" y="4" rx="2" />
    <path d="M3 10h18" />
  </Svg>
);

export const GridIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect width="7" height="7" x="3" y="3" rx="1" />
    <rect width="7" height="7" x="14" y="3" rx="1" />
    <rect width="7" height="7" x="14" y="14" rx="1" />
    <rect width="7" height="7" x="3" y="14" rx="1" />
  </Svg>
);

export const SearchIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.3-4.3" />
  </Svg>
);

/* ---------------------------------------------------------------------------
 * Actions
 * ------------------------------------------------------------------------- */

export const PlusIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M5 12h14M12 5v14" />
  </Svg>
);

export const CheckIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M20 6 9 17l-5-5" />
  </Svg>
);

export const RefreshIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
    <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
    <path d="M8 16H3v5" />
  </Svg>
);

export const ArchiveIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect width="20" height="5" x="2" y="3" rx="1" />
    <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
    <path d="M10 12h4" />
  </Svg>
);

/* ---------------------------------------------------------------------------
 * Status & metadata
 * ------------------------------------------------------------------------- */

export const ClockIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Svg>
);

export const BellIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M10.27 21a2 2 0 0 0 3.46 0" />
    <path d="M3.26 15.32A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.68C19.41 13.97 18 12.29 18 8A6 6 0 0 0 6 8c0 4.29-1.41 5.97-2.74 7.32" />
  </Svg>
);

/* ---------------------------------------------------------------------------
 * Time ladder — one glyph per rung (ADR 0004 §2)
 *
 * The shape, the border and the glyph all say the same thing three times over.
 * That redundancy is the point: a row carrying only the word 「下午」 is a
 * label, while a row carrying a half-filled circle *and* the word is a shape
 * you can learn once and then recognise at a glance across every surface.
 *
 * `TimeNoneIcon` is a single rule, deliberately: "no time" has no container,
 * so it must not look like a badge that happens to be empty.
 * ------------------------------------------------------------------------- */

/** 「某天」— a whole day: square-ish, with a single dot. */
export const TimeDayIcon = (p: IconProps) => (
  <Svg {...p}>
    <rect x="4" y="4" width="16" height="16" rx="3" />
    <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
  </Svg>
);

/** 「某天下午」— half a day: the same circle, filled only on one side. */
export const TimePeriodIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none" />
  </Svg>
);

/** 「几点」— one moment: a clock. */
export const TimeClockIcon = ClockIcon;

/** 「不限」— no time: a bare rule, no container. */
export const TimeNoneIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M6 12h12" />
  </Svg>
);

export const HelpIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
    <path d="M12 17h.01" />
  </Svg>
);

export const GearIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);

/* ---------------------------------------------------------------------------
 * Chevrons & overflow
 * ------------------------------------------------------------------------- */

export const ChevronLeftIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="m15 18-6-6 6-6" />
  </Svg>
);

export const ChevronRightIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="m9 18 6-6-6-6" />
  </Svg>
);

export const ChevronDownIcon = (p: IconProps) => (
  <Svg {...p}>
    <path d="m6 9 6 6 6-6" />
  </Svg>
);

export const MoreIcon = (p: IconProps) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="1" fill="currentColor" />
    <circle cx="19" cy="12" r="1" fill="currentColor" />
    <circle cx="5" cy="12" r="1" fill="currentColor" />
  </Svg>
);
