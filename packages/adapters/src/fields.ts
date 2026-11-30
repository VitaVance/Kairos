import type { Recurrence, TaskPatch } from '@todolist/core';
import { encodeRecurrenceValue } from './recurrence-codec.js';

/**
 * The single source of truth for *which* domain fields may be written.
 *
 * Both the SQLite and the in-memory adapters import these lists, so "what is
 * patchable" can never drift between backends. Ids, `createdAt` and
 * `updatedAt` are intentionally absent: they are owned by the repository.
 */
export const TASK_PATCH_FIELDS = [
  'listId',
  'title',
  'notes',
  'status',
  'important',
  'urgent',
  'dueAt',
  'dueDate',
  'allDay',
  // Easy to miss: this list is the allowlist `buildAssignments()` iterates,
  // so a domain field absent here is silently dropped from every UPDATE.
  'duePeriod',
  'recurrence',
  'completedAt',
] as const;

export const LIST_PATCH_FIELDS = ['name', 'color', 'order', 'archived'] as const;
/**
 * Creation-only fields. Not patchable: a list's system identity is minted once
 * by whoever creates it and must never be set or cleared by a later update —
 * otherwise a rename path could strip the inbox of its identity.
 */
export const LIST_CREATE_FIELDS = [...LIST_PATCH_FIELDS, 'systemKey'] as const;

export const EVENT_PATCH_FIELDS = [
  'listId',
  'title',
  'notes',
  'startAt',
  'endAt',
  'allDay',
] as const;

export type TaskPatchField = (typeof TASK_PATCH_FIELDS)[number];
export type ListPatchField = (typeof LIST_PATCH_FIELDS)[number];
export type EventPatchField = (typeof EVENT_PATCH_FIELDS)[number];

/**
 * Domain field → SQL column. SQLite builds SET clauses from this allowlist,
 * never from caller-supplied strings, so values always go through `?`.
 */
export const TASK_FIELD_COLUMNS: Record<TaskPatchField, string> = {
  listId: 'list_id',
  title: 'title',
  notes: 'notes',
  status: 'status',
  important: 'important',
  urgent: 'urgent',
  dueAt: 'due_at',
  dueDate: 'due_date',
  allDay: 'all_day',
  duePeriod: 'due_period',
  recurrence: 'recurrence',
  completedAt: 'completed_at',
};

export const LIST_FIELD_COLUMNS: Record<ListPatchField, string> = {
  name: 'name',
  color: 'color',
  // `order` is a SQL keyword: it must stay quoted everywhere it is emitted,
  // or SQLite rejects the statement with `near "order": syntax error`.
  order: '"order"',
  archived: 'archived',
};

/** Column for every creatable list field, including the creation-only ones. */
export const LIST_CREATE_FIELD_COLUMNS: Record<(typeof LIST_CREATE_FIELDS)[number], string> = {
  ...LIST_FIELD_COLUMNS,
  systemKey: 'system_key',
};

export const EVENT_FIELD_COLUMNS: Record<EventPatchField, string> = {
  listId: 'list_id',
  title: 'title',
  notes: 'notes',
  startAt: 'start_at',
  endAt: 'end_at',
  allDay: 'all_day',
};

/** SQLite has no boolean type; encode booleans as 0/1 at the boundary. */
export function encodeSqlValue(value: unknown): unknown {
  return typeof value === 'boolean' ? (value ? 1 : 0) : value;
}

/**
 * Task field → SQL parameter value.
 *
 * `recurrence` is a structured value; the column stores its canonical JSON
 * (or NULL). This is the ONE place that conversion happens for updates, and
 * `taskToRow`/`rowToTask` do the same for full-row reads/writes, so the two
 * paths can never disagree' about the stored representation.
 */
export function encodeTaskFieldValue(field: string, value: unknown): unknown {
  if (field === 'recurrence') {
    return encodeRecurrenceValue(value as Recurrence | null | undefined);
  }
  return encodeSqlValue(value);
}

/**
 * Collect the caller-provided keys of a patch that are on the allowlist.
 * `undefined` means "not provided" and is skipped, which makes `{}` and
 * `{ title: undefined }` no-ops instead of writing NULL.
 *
 * `encode` defaults to the boolean-only encoder; the SQLite task repository
 * passes `encodeTaskFieldValue` so structured fields are serialized.
 */
export function buildAssignments(
  fields: readonly string[],
  columns: Readonly<Record<string, string>>,
  patch: Readonly<Record<string, unknown>>,
  encode: (field: string, value: unknown) => unknown = (_field, value) => encodeSqlValue(value),
): { readonly set: readonly string[]; readonly values: readonly unknown[] } {
  const set: string[] = [];
  const values: unknown[] = [];
  for (const field of fields) {
    const value = patch[field];
    if (value === undefined) continue;
    set.push(`${columns[field]!} = ?`);
    values.push(encode(field, value));
  }
  return { set, values };
}

/** Narrow a task patch for the generic assignment builder. */
export function taskPatchRecord(patch: TaskPatch): Record<string, unknown> {
  return patch as Record<string, unknown>;
}

/**
 * `items` 的可改字段（schema v6，ADR 0008）。
 *
 * 和 `TASK_PATCH_FIELDS` 的差别是这一组**故意包含** `granularity`、
 * `startAt`、`endAt`、`blocksTime` —— 这四样正是「一个概念」带来的新能力，
 * 而它们必须能改，否则 C 阶段的区间编辑落不了地。
 *
 * 注意 `allDay`、`dueAt` 不在表里：`items` 用 `granularity` + `due_date` +
 * `start_at` 表达同一组事实，留着旧字段会让「同一件事有两个真相」重新长回来。
 */
export const ITEM_PATCH_FIELDS = [
  'listId',
  'title',
  'notes',
  'status',
  'important',
  'urgent',
  'granularity',
  'startAt',
  'endAt',
  'dueDate',
  'duePeriod',
  'blocksTime',
  'recurrence',
  'completedAt',
] as const;

export type ItemPatchField = (typeof ITEM_PATCH_FIELDS)[number];

export const ITEM_FIELD_COLUMNS: Record<ItemPatchField, string> = {
  listId: 'list_id',
  title: 'title',
  notes: 'notes',
  status: 'status',
  important: 'important',
  urgent: 'urgent',
  granularity: 'granularity',
  startAt: 'start_at',
  endAt: 'end_at',
  dueDate: 'due_date',
  duePeriod: 'due_period',
  blocksTime: 'blocks_time',
  recurrence: 'recurrence',
  completedAt: 'completed_at',
};

export function encodeItemFieldValue(field: string, value: unknown): unknown {
  if (field === 'recurrence') {
    return encodeRecurrenceValue(value as Recurrence | null | undefined);
  }
  // 无清单的条目用 '' 表示（沿用 itemFromEvent 的约定），写库时落成 NULL。
  if (field === 'listId' && value === '') return null;
  return encodeSqlValue(value);
}
