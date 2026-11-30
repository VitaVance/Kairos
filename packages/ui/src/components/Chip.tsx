export interface ChipProps {
  title: string;
  /** Preformatted time label, e.g. "8:00 - 9:00". */
  time?: string;
  /** Hue base color, e.g. "#5b8def". Used for the left rule. */
  color: string;
  /** Tint background; when omitted a translucent version of `color` is used. */
  tint?: string;
  done?: boolean;
  allDay?: boolean;
  /**
   * 时间说到多细（ADR 0004 §2）。和行上的时间阶梯共用同一套形状语言：
   * 某天是实心方角、半天是圆角、几点是更细的条。
   *
   * 缺省时不加任何精度修饰 —— 调用方没给信息比给错信息好。
   */
  granularity?: 'none' | 'day' | 'period' | 'time';
  onClick?: () => void;
}

/**
 * Calendar event chip. A container query hides the time label when the chip
 * gets too narrow, instead of letting the title collapse to one character.
 *
 * The precision modifier is a *border-radius + bar-width* difference, not a
 * new colour: a chip already carries its list's hue, and stacking a second
 * colour language on it would make the calendar unreadable. Roundness is the
 * cheapest signal that survives at 11px in a 140px cell.
 */
export function Chip({
  title,
  time,
  color,
  tint,
  done = false,
  allDay = false,
  granularity,
  onClick,
}: ChipProps) {
  const style: Record<string, string> = { '--chip-color': color };
  if (tint) style['--chip-tint'] = tint;
  const interactive = typeof onClick === 'function';

  const content = (
    <>
      {allDay ? <span className="tl-chip__dot" aria-hidden="true" /> : null}
      <span className="tl-chip__title">{title}</span>
      {time ? <span className="tl-chip__time">{time}</span> : null}
    </>
  );

  const cls = [
    'tl-chip',
    done ? 'tl-chip--done' : '',
    allDay ? 'tl-chip--allday' : '',
    granularity ? `tl-chip--${granularity}` : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (!interactive) {
    return (
      <span className={cls} style={style as never}>
        {content}
      </span>
    );
  }

  return (
    <button
      type="button"
      className={cls}
      style={style as never}
      onClick={(event) => {
        // Chips usually sit inside a clickable container (a month cell that
        // opens the day). Opening the entry must not also trigger the parent.
        event.stopPropagation();
        onClick?.();
      }}
    >
      {content}
    </button>
  );
}
