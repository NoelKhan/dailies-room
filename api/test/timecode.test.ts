import { describe, expect, it } from 'vitest';
import {
  framesToTimecode,
  frameAtTime,
  parseRate,
  rateLabel,
  supportsDropFrame,
  timeOfFrame,
  timecodeToFrames,
} from '../src/timecode.js';

const R23976 = { num: 24000, den: 1001 };
const R2997 = { num: 30000, den: 1001 };
const R5994 = { num: 60000, den: 1001 };
const R25 = { num: 25, den: 1 };

describe('23.976 non-drop', () => {
  it('counts 24 labels per second', () => {
    expect(framesToTimecode(0, R23976)).toBe('00:00:00:00');
    expect(framesToTimecode(23, R23976)).toBe('00:00:00:23');
    expect(framesToTimecode(24, R23976)).toBe('00:00:01:00');
    expect(framesToTimecode(1440, R23976)).toBe('00:01:00:00');
    expect(framesToTimecode(86400, R23976)).toBe('01:00:00:00');
  });

  it('runs slower than the wall clock: one real hour is 86313.6 frames', () => {
    // 3600 s at 24000/1001 fps is 86313.6 frames, so the label after one real hour is 00:59:56:09.
    expect(frameAtTime(3600, R23976)).toBe(86313);
    expect(framesToTimecode(86313, R23976)).toBe('00:59:56:09');
  });

  it('adds a start timecode and round-trips', () => {
    const start = timecodeToFrames('01:00:00:00', R23976);
    expect(start).toBe(86400);
    expect(framesToTimecode(start + 100, R23976)).toBe('01:00:04:04');
    for (const f of [0, 1, 23, 24, 1439, 1440, 86399, 86400, 123457]) {
      expect(timecodeToFrames(framesToTimecode(f, R23976), R23976)).toBe(f);
    }
  });

  it('refuses drop-frame at 23.976', () => {
    expect(supportsDropFrame(R23976)).toBe(false);
    expect(() => framesToTimecode(0, R23976, true)).toThrow(/drop-frame/);
  });
});

describe('29.97 drop-frame', () => {
  it('skips labels ;00 and ;01 at each minute except every tenth', () => {
    expect(framesToTimecode(1799, R2997, true)).toBe('00:00:59;29');
    expect(framesToTimecode(1800, R2997, true)).toBe('00:01:00;02');
    expect(framesToTimecode(3597, R2997, true)).toBe('00:01:59;29');
    expect(framesToTimecode(3598, R2997, true)).toBe('00:02:00;02');
    expect(framesToTimecode(17981, R2997, true)).toBe('00:09:59;29');
    expect(framesToTimecode(17982, R2997, true)).toBe('00:10:00;00');
    expect(framesToTimecode(17983, R2997, true)).toBe('00:10:00;01');
  });

  it('stays in step with the wall clock: one real hour is 01:00:00;00', () => {
    expect(frameAtTime(3600, R2997)).toBe(107892);
    expect(framesToTimecode(107892, R2997, true)).toBe('01:00:00;00');
    expect(timecodeToFrames('01:00:00;00', R2997, true)).toBe(107892);
  });

  it('round-trips every frame for 30 minutes', () => {
    for (let f = 0; f < 30 * 60 * 30; f++) {
      const tc = framesToTimecode(f, R2997, true);
      if (timecodeToFrames(tc, R2997, true) !== f) throw new Error(`frame ${f} -> ${tc}`);
    }
  });

  it('rejects a dropped label', () => {
    expect(() => timecodeToFrames('00:01:00;00', R2997, true)).toThrow(/dropped/);
    expect(() => timecodeToFrames('00:01:00;01', R2997, true)).toThrow(/dropped/);
    expect(timecodeToFrames('00:10:00;00', R2997, true)).toBe(17982);
  });

  it('29.97 non-drop uses colons and 30 labels per second', () => {
    expect(framesToTimecode(1800, R2997)).toBe('00:01:00:00');
    expect(framesToTimecode(107892, R2997)).toBe('00:59:56:12');
  });
});

describe('other rates', () => {
  it('59.94 drop-frame drops four labels', () => {
    expect(framesToTimecode(3600, R5994, true)).toBe('00:01:00;04');
    expect(framesToTimecode(35964, R5994, true)).toBe('00:10:00;00');
  });

  it('25 fps', () => {
    expect(framesToTimecode(90000, R25)).toBe('01:00:00:00');
    expect(framesToTimecode(24, R25)).toBe('00:00:00:24');
  });

  it('wraps past 24 hours', () => {
    expect(framesToTimecode(24 * 3600 * 25 + 1, R25)).toBe('00:00:00:01');
  });
});

describe('time and frame conversion', () => {
  it('maps the middle of a frame back to that frame', () => {
    for (const f of [0, 1, 2, 1000, 86313]) {
      expect(frameAtTime(timeOfFrame(f, R23976) + 0.5 / (24000 / 1001), R23976)).toBe(f);
      expect(frameAtTime(timeOfFrame(f, R23976), R23976)).toBe(f);
    }
  });

  it('survives media times rounded to the microsecond, as browsers report them', () => {
    expect(frameAtTime(2.035366, R2997)).toBe(61);
    expect(frameAtTime(0.033366, R2997)).toBe(1);
    expect(frameAtTime(41.708333, R23976)).toBe(1000);
  });

  it('parses ffprobe rates and labels them', () => {
    expect(parseRate('24000/1001')).toEqual(R23976);
    expect(parseRate('25/1')).toEqual(R25);
    expect(parseRate('50')).toEqual({ num: 50, den: 1 });
    expect(() => parseRate('0/0')).toThrow();
    expect(rateLabel(R23976)).toBe('23.976');
    expect(rateLabel(R2997)).toBe('29.97');
    expect(rateLabel(R25)).toBe('25');
  });

  it('rejects malformed timecodes', () => {
    expect(() => timecodeToFrames('1:00:00', R25)).toThrow();
    expect(() => timecodeToFrames('00:00:00:25', R25)).toThrow(/frames/);
    expect(() => timecodeToFrames('00:60:00:00', R25)).toThrow();
  });
});
