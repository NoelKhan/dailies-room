import { describe, expect, it } from 'vitest';
import { frameAtMediaTime, frameFromTimecode, seekTimeForFrame, timecodeLabel, type FrameIndex } from './frames';

const ntsc: FrameIndex = {
  version: 1,
  fps: { num: 30000, den: 1001 },
  gop: 30,
  frame_count: 20000,
  first_pts: 0.1,
  duration_s: 20000 / (30000 / 1001),
  width: 1280,
  height: 720,
};
const df = { drop_frame: true, start_frame: 107892 }; // 01:00:00;00 at 29.97 DF

describe('frame maths', () => {
  it('maps media time to frames after the first pts', () => {
    expect(frameAtMediaTime(0, ntsc)).toBe(0);
    expect(frameAtMediaTime(0.1, ntsc)).toBe(0);
    expect(frameAtMediaTime(0.1 + 1001 / 30000, ntsc)).toBe(1);
    expect(frameAtMediaTime(1e6, ntsc)).toBe(19999);
  });

  it('seeks to the middle of every frame and reads the same frame back', () => {
    for (const f of [0, 1, 29, 30, 1799, 17982, 19999]) {
      expect(frameAtMediaTime(seekTimeForFrame(f, ntsc), ntsc)).toBe(f);
    }
  });

  it('reads microsecond-rounded browser media time as the right frame', () => {
    const start61 = Math.round(((61 * 1001) / 30000) * 1e6) / 1e6; // 2.035367 s, as a browser reports it
    expect(frameAtMediaTime(0.1 + start61, ntsc)).toBe(61);
    expect(frameAtMediaTime(Math.floor(((61 * 1001) / 30000) * 1e6) / 1e6, { ...ntsc, first_pts: 0 })).toBe(61);
  });

  it('labels frames with drop-frame timecode and parses them back', () => {
    expect(timecodeLabel(0, ntsc, df)).toBe('01:00:00;00');
    expect(timecodeLabel(17982, ntsc, df)).toBe('01:10:00;00');
    expect(timecodeLabel(1800, ntsc, df)).toBe('01:01:00;02');
    expect(frameFromTimecode('01:10:00;00', ntsc, df)).toBe(17982);
    expect(frameFromTimecode('00:59:59;29', ntsc, df)).toBeNull();
    expect(frameFromTimecode('nonsense', ntsc, df)).toBeNull();
  });

  it('handles 23.976 non-drop', () => {
    const film: FrameIndex = { ...ntsc, fps: { num: 24000, den: 1001 }, first_pts: 0 };
    const nd = { drop_frame: false, start_frame: 86400 };
    expect(timecodeLabel(24, film, nd)).toBe('01:00:01:00');
    expect(frameFromTimecode('01:00:01:00', film, nd)).toBe(24);
  });
});
