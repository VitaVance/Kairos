import { ClockIcon, TimeDayIcon, TimeNoneIcon, TimePeriodIcon } from '@todolist/ui';
import type { LadderRung } from './time-ladder';

/**
 * 一档一枚图标。`none` 档用一道横线，不是空框 —— 「没有时间」不该看起来像
 * 一个恰好空了的容器。
 *
 * `day` 是方角实心底、`period` 是圆角 + 半填圆、`time` 是钟表、`none` 是裸横线：
 * 四个形状彼此的**轮廓差异**足够大，缩到 13px 也能靠外框分辨，不必依赖颜色。
 */
const GLYPH = {
  none: TimeNoneIcon,
  day: TimeDayIcon,
  period: TimePeriodIcon,
  time: ClockIcon,
} as const;

/**
 * 时间阶梯的**形状**部分（ADR 0004 §2）。
 *
 * 形状语言里有六档，只有四档进了模型；另外两档（周、月/区间）等 B 阶段的
 * `granularity` 到位再加 —— 这里不预造一个用不上的形状，那只会让
 * 「加一档」变成「先拆一个假档」。
 *
 * 这个组件**只画形状与形状内的文字**，不决定它出现在行的什么位置：
 * 板上在标题右侧，清单上在尾部。位置由行自己定，形状必须一致 ——
 * 同一件事在两处长得不一样，正是 v2 之前那版的老毛病。
 */
export interface TimeLadderProps {
  rung: LadderRung;
  /** 日期措辞（今天/周五/12月3日），`none` 档为空。 */
  lead: string;
  /** 时刻或半天名，`day` / `none` 档为空。 */
  main: string;
  /**
   * 未排期时用清单名替代日期 —— 行上的这一格不应该是空的，
   * 它应该回答「这件事属于哪儿」。
   */
  fallbackLabel?: string;
  /** 未排期时的清单色点。 */
  fallbackColor?: string;
  /** 已过期：换成危险色，但**形状本身不变** —— 一眼仍能看出精度。 */
  late?: boolean;
  /** 窗口已过：警告色（区间档在 C 阶段才用得到，这里先接住）。 */
  passed?: boolean;
}

export function TimeLadder({
  rung,
  lead,
  main,
  fallbackLabel,
  fallbackColor,
  late = false,
  passed = false,
}: TimeLadderProps) {
  const Glyph = GLYPH[rung];
  const className = ['lad', `lad--${rung}`, late ? 'is-late' : '', passed ? 'is-passed' : '']
    .filter(Boolean)
    .join(' ');

  if (rung === 'none') {
    /*
     * 未排期且要显示清单名时，**不画形状** —— 只剩一枚清单色点。
     *
     * 「没有时间」的形状是一道裸横线；再叠一个清单点就成了「横线 + 圆点 +
     * 文字」三件东西挤在一格里，读起来像减号后面跟着一个项目符号。
     * 有清单名的时候，这一格要回答的是「属于哪儿」，形状就该让位。
     *
     * 没有清单名时（整屏就是一个清单，名字已经写在标题里），只留那道横线：
     * 它是「不限」的形状，而不是一个空了的容器。
     */
    if (fallbackLabel !== undefined) {
      return (
        <span className={className}>
          {fallbackColor === undefined ? null : (
            <i className="lad__dot" style={{ background: fallbackColor }} />
          )}
          <span>{fallbackLabel}</span>
        </span>
      );
    }
    return (
      <span className={className}>
        <Glyph size={13} />
      </span>
    );
  }

  return (
    <span className={className}>
      <Glyph size={13} />
      {/*
        两段文字的分工，和设计稿一致：日期是「安静的那一半」，时刻/半天名才是
        这一格要说的话。「周五 14:00」如果两段同权重，眼睛会先读到日期 ——
        而"周五"是几乎每件事都有的信息，"14:00" 才是这一条的特征。

        `lad__pre` 就是那个安静的槽位；它在 `time` 档里靠 opacity 提亮，
        因为那一档整体是深底白字，静音色在白字上不存在。
      */}
      {lead === '' ? null : <span className="lad__pre">{lead}</span>}
      {main === '' ? null : <span>{main}</span>}
    </span>
  );
}
