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
  /**
   * 这是不是一个**跨天条目在非首日**的续段。
   *
   * 月视图把一个 22:00→次日 10:00 的日程画在两格里。第二格如果和第一格
   * 长得完全一样（左侧一整条色条、方角），读起来就是「两个日程」，而不是
   * 「同一个日程还没完」。续段去掉左侧色条、并让起始角保持方角 —— 和
   * ADR 0004 里「跨周时按周切段，续段不加圆角、不带前导竖条」是同一条规则。
   */
  continuation?: boolean;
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
  continuation = false,
  onClick,
}: ChipProps) {
  const style: Record<string, string> = { '--chip-color': color };
  if (tint) style['--chip-tint'] = tint;
  const interactive = typeof onClick === 'function';
  /* Month and multi-week cells clip the title to one line. Without a native
     tooltip the truncated half of "下午：回客户邮件" is simply gone — the user
     has no way to read it short of opening the day. `title` on the outermost
     element covers the whole chip, including the time label. */
  const tooltip = time ? `${time} ${title}` : title;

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
    continuation ? 'tl-chip--cont' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (!interactive) {
    return (
      <span className={cls} style={style as never} title={tooltip}>
        {content}
      </span>
    );
  }

  return (
    <button
      type="button"
      className={cls}
      style={style as never}
      title={tooltip}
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
