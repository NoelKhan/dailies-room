import { describe, expect, it } from 'vitest';
import { toCsv, toResolveEdl, type NoteThread } from '../src/export.js';

const at = '2026-12-13T10:00:00.000Z';
const thread = (id: string, frame: number, body: string, extra: Partial<NoteThread> = {}): NoteThread => ({
  id,
  frame,
  author: 'Ana',
  body,
  resolved: false,
  createdAt: at,
  replies: [],
  ...extra,
});

describe('Resolve marker EDL', () => {
  it('writes one marker per thread at start timecode + frame', () => {
    const edl = toResolveEdl({
      title: 'Ep1 v2',
      rate: { num: 24000, den: 1001 },
      dropFrame: false,
      startFrame: 86400,
      threads: [
        thread('a', 100, 'Boom in frame'),
        thread('b', 1440, 'Grade | warmer\nplease', {
          resolved: true,
          replies: [{ id: 'c', frame: 1440, author: 'Ben', body: 'Done', resolved: false, createdAt: at }],
        }),
      ],
    });
    expect(edl.split('\r\n')).toEqual([
      'TITLE: Ep1 v2',
      'FCM: NON-DROP FRAME',
      '',
      '001  001      V     C        01:00:04:04 01:00:04:05 01:00:04:04 01:00:04:05  ',
      ' |C:ResolveColorBlue |M:Ana: Boom in frame |D:1',
      '',
      '002  001      V     C        01:01:00:00 01:01:00:01 01:01:00:00 01:01:00:01  ',
      ' |C:ResolveColorGreen |M:Ana: Grade / warmer please // Ben: Done |D:1',
      '',
    ]);
  });

  it('uses drop-frame labels at 29.97', () => {
    const edl = toResolveEdl({
      title: 't',
      rate: { num: 30000, den: 1001 },
      dropFrame: true,
      startFrame: 107892,
      threads: [thread('a', 17982, 'ten minutes in')],
    });
    expect(edl).toContain('FCM: DROP FRAME');
    expect(edl).toContain('01:10:00;00 01:10:00;01 01:10:00;00 01:10:00;01');
  });
});

describe('CSV', () => {
  it('quotes, defuses formulas and lists replies under their thread', () => {
    const csv = toCsv({
      title: 't',
      rate: { num: 25, den: 1 },
      dropFrame: false,
      startFrame: 0,
      threads: [
        thread('a', 50, '=HYPERLINK("x")', {
          replies: [{ id: 'r', frame: 50, author: 'Ben, DP', body: 'ok', resolved: false, createdAt: at }],
        }),
      ],
    });
    expect(csv.split('\r\n')).toEqual([
      'thread,comment_id,parent_id,frame,timecode,author,comment,resolved,created_at',
      `1,a,,50,00:00:02:00,Ana,"'=HYPERLINK(""x"")",false,${at}`,
      `1,r,a,50,00:00:02:00,"Ben, DP",ok,false,${at}`,
      '',
    ]);
  });
});
