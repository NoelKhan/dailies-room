// Note exports: a DaVinci Resolve marker EDL (Timeline > Import > Timeline Markers from EDL)
// and a CSV. Both take threads (a root comment plus replies), already ordered by frame.
import { framesToTimecode, type Rate } from './timecode.js';

export interface NoteComment {
  id: string;
  frame: number;
  author: string;
  body: string;
  resolved: boolean;
  createdAt: string;
}

export interface NoteThread extends NoteComment {
  replies: NoteComment[];
}

export interface ExportInput {
  title: string;
  rate: Rate;
  dropFrame: boolean;
  /** Start timecode as a frame count, added to every comment frame (01:00:00:00 by default). */
  startFrame: number;
  threads: NoteThread[];
}

/** Resolve reads one line per marker; `|` separates fields, so it and newlines are flattened. */
function edlText(s: string): string {
  return s
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\|/g, '/')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function toResolveEdl(input: ExportInput): string {
  const { rate, dropFrame, startFrame } = input;
  const lines = [
    `TITLE: ${edlText(input.title) || 'dailies-room notes'}`,
    `FCM: ${dropFrame ? 'DROP FRAME' : 'NON-DROP FRAME'}`,
    '',
  ];
  input.threads.forEach((t, i) => {
    const num = String(i + 1).padStart(3, '0');
    const tcIn = framesToTimecode(startFrame + t.frame, rate, dropFrame);
    const tcOut = framesToTimecode(startFrame + t.frame + 1, rate, dropFrame);
    const text = [t, ...t.replies].map((c) => `${c.author}: ${c.body}`).join(' // ');
    const color = t.resolved ? 'ResolveColorGreen' : 'ResolveColorBlue';
    lines.push(`${num}  001      V     C        ${tcIn} ${tcOut} ${tcIn} ${tcOut}  `);
    lines.push(` |C:${color} |M:${edlText(text)} |D:1`);
    lines.push('');
  });
  return lines.join('\r\n');
}

/** Quote per RFC 4180, and defuse spreadsheet formulas (a leading = + - @ tab or CR). */
function csvCell(v: string | number | boolean): string {
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_HEADER = [
  'thread',
  'comment_id',
  'parent_id',
  'frame',
  'timecode',
  'author',
  'comment',
  'resolved',
  'created_at',
];

export function toCsv(input: ExportInput): string {
  const { rate, dropFrame, startFrame } = input;
  const rows: (string | number | boolean)[][] = [CSV_HEADER];
  input.threads.forEach((t, i) => {
    const tc = framesToTimecode(startFrame + t.frame, rate, dropFrame);
    for (const c of [t, ...t.replies]) {
      rows.push([i + 1, c.id, c === t ? '' : t.id, t.frame, tc, c.author, c.body, t.resolved, c.createdAt]);
    }
  });
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
