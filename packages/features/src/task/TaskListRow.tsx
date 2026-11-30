import { useEffect, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { Instant, LocalDate, Task, TaskId } from '@todolist/core';
import { isOverdue } from '@todolist/core';
import { Checkbox, useTranslation } from '@todolist/ui';
import { ladderLabel } from './time-ladder';
import { TimeLadder } from './TimeLadder';
import type { ClickNode } from './row-click';
import { shouldActivateRow } from './row-click';

export interface TaskListRowProps {
  task: Task;
  today: LocalDate;
  /**
   * 未排期时这一格显示什么。清单表面本来不写清单名（整屏是一个清单），
   * 但扁平清单会跨清单混排（今天 / 最近 7 天 / 全部），所以那里必须给。
   *
   * 不给时未排期的行只剩一道裸横线 —— 那是有意义的下限（「没有时间」），
   * 但一行里只有一个减号读不出任何东西。
   */
  fallbackLabel?: string;
  fallbackColor?: string;
  /**
   * The clock, for the overdue shape. Typed as `Instant` so it matches the
   * prop every other clock-aware surface takes; optional so a caller that only
   * renders an archive (or a story) need not invent one — without it the row
   * simply never claims to be late.
   */
  now?: Instant;
  /** Row-body click and the chevron both open the detail panel. */
  onOpen: (id: TaskId) => void;
  /** Checkbox only — completing is the one destructive gesture on the row. */
  onToggle: (id: TaskId, source: 'checkbox' | 'row') => void;
  /** Confirmed delete — only called on the second click. */
  onDelete: (id: TaskId) => void;
  /** True while the completion animation for this row should play. */
  fresh?: boolean;
}

/**
 * One task row for flat lists. Presentational + local confirm state only:
 * the parent owns the mutations so every row shares one reload cycle.
 *
 * Interaction model (shared with `QuadrantRow`): the row body *opens* the
 * task; only the checkbox completes it. Completing is the one gesture here
 * that can create a second row (a recurring task spawns its next
 * occurrence) and it was previously reachable by any stray click on the
 * title — the row you meant to read became the row you finished. Opening is
 * reversible, so it gets the large target.
 */
export function TaskListRow({
  task,
  today,
  now,
  fallbackLabel,
  fallbackColor,
  onOpen,
  onToggle,
  onDelete,
  fresh = false,
}: TaskListRowProps) {
  const { t } = useTranslation('task');
  const { t: tCommon } = useTranslation('common');
  const [confirming, setConfirming] = useState(false);
  const done = task.status === 'done';
  const ladder = ladderLabel(task, today);

  // A row element can be reused for a different task (filter change, list
  // reorder). The armed state belongs to the task it was armed for, so drop it
  // rather than letting one click delete whatever now occupies this position.
  useEffect(() => {
    setConfirming(false);
  }, [task.id]);

  const handleRowClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    // The checkbox, chevron and delete button (and any link inside the title)
    // own their clicks; the row only acts on the leftover body area.
    if (!shouldActivateRow(event.target as unknown as ClickNode, event.currentTarget as unknown as ClickNode)) {
      return;
    }
    onOpen(task.id);
  };

  return (
    <div
      className={`tk-row${done ? ' tk-row--done' : ''}${fresh ? ' tk-row--fresh' : ''}`}
      onClick={handleRowClick}
    >
      <Checkbox
        checked={done}
        onChange={() => onToggle(task.id, 'checkbox')}
        aria-label={
          done
            ? t('row.uncompleteAria', { title: task.title })
            : t('row.completeAria', { title: task.title })
        }
      />
      <span className="tk-row__title">{task.title}</span>

      {/*
        未排期时退回清单名 —— 扁平清单跨清单混排，「无日期」那一组里
        一行只有一道横线的话，这一格就白占了。有日期的行用形状说话，
        没有日期的行用归属说话。
      */}
      <TimeLadder
        rung={ladder.rung}
        lead={ladder.lead}
        main={ladder.main}
        fallbackLabel={fallbackLabel}
        fallbackColor={fallbackColor}
        late={now !== undefined && isOverdue(task, now)}
      />
      <button
        type="button"
        className={`tk-row__delete${confirming ? ' tk-row__delete--confirm' : ''}`}
        aria-label={
          confirming
            ? t('row.confirmDeleteAria', { title: task.title })
            : t('row.deleteAria', { title: task.title })
        }
        onClick={() => {
          if (confirming) onDelete(task.id);
          else setConfirming(true);
        }}
        onBlur={() => setConfirming(false)}
        onKeyDown={(e) => {
          // Escape must get the row out of the armed state without deleting;
          // blur only fires when focus actually moves elsewhere.
          if (e.key === 'Escape' && confirming) {
            e.stopPropagation();
            setConfirming(false);
          }
        }}
      >
        {confirming ? t('row.confirm') : tCommon('buttons.delete')}
      </button>

      {/* The chevron stays as an explicit, labelled affordance even though the
          row body now opens the task too: the label is what a screen reader
          announces, and a visible affordance keeps "this opens" discoverable
          without hovering the whole row. */}
      <button
        type="button"
        className="tk-row__open"
        aria-label={t('row.openAria', { title: task.title })}
        title={t('row.openHint')}
        onClick={() => onOpen(task.id)}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
          <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
    </div>
  );
}
