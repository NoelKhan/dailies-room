// SMPTE timecode maths. Everything is stored as a frame number; timecode is only a label.
// A rate is a rational (24000/1001 for 23.976). Labels count at the nominal rate (24, 30, 60);
// drop-frame (29.97 and 59.94 only) skips label numbers, never frames, to stay near wall-clock.

export interface Rate {
  num: number;
  den: number;
}

const TC = /^(\d{2}):(\d{2}):(\d{2})([:;.])(\d{2})$/;

export function parseRate(text: string): Rate {
  const [a, b = '1'] = text.trim().split('/');
  const num = Number(a);
  const den = Number(b);
  if (!Number.isInteger(num) || !Number.isInteger(den) || num <= 0 || den <= 0) {
    throw new Error(`bad frame rate: ${text}`);
  }
  return { num, den };
}

export function fps(rate: Rate): number {
  return rate.num / rate.den;
}

export function nominal(rate: Rate): number {
  return Math.round(rate.num / rate.den);
}

export function rateLabel(rate: Rate): string {
  return String(Math.round(fps(rate) * 1000) / 1000);
}

export function supportsDropFrame(rate: Rate): boolean {
  const n = nominal(rate);
  return rate.den === 1001 && (n === 30 || n === 60);
}

function dropPerMinute(rate: Rate): number {
  return nominal(rate) === 60 ? 4 : 2;
}

function checkDrop(rate: Rate, dropFrame: boolean): void {
  if (dropFrame && !supportsDropFrame(rate)) {
    throw new Error(`drop-frame timecode needs 29.97 or 59.94 fps, not ${rateLabel(rate)}`);
  }
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** Frame number (0-based, may include a start offset) to a timecode label. Wraps at 24 h. */
export function framesToTimecode(frame: number, rate: Rate, dropFrame = false): string {
  if (!Number.isInteger(frame) || frame < 0) throw new Error(`bad frame number: ${frame}`);
  checkDrop(rate, dropFrame);
  const n = nominal(rate);
  let label = frame;
  if (dropFrame) {
    const drop = dropPerMinute(rate);
    const per10 = n * 600 - drop * 9;
    const perMin = n * 60 - drop;
    const tens = Math.floor(frame / per10);
    const rem = frame % per10;
    label = frame + drop * 9 * tens + (rem > drop ? drop * Math.floor((rem - drop) / perMin) : 0);
  }
  label %= n * 86400;
  const ff = label % n;
  const totalS = Math.floor(label / n);
  const sep = dropFrame ? ';' : ':';
  return `${pad(Math.floor(totalS / 3600))}:${pad(Math.floor(totalS / 60) % 60)}:${pad(totalS % 60)}${sep}${pad(ff)}`;
}

/** A timecode label back to a frame number. `;` or `:` before the frames are both accepted. */
export function timecodeToFrames(tc: string, rate: Rate, dropFrame = false): number {
  checkDrop(rate, dropFrame);
  const m = TC.exec(tc.trim());
  if (!m) throw new Error(`bad timecode: ${tc}`);
  const [hh, mm, ss, ff] = [m[1], m[2], m[3], m[5]].map(Number) as [number, number, number, number];
  const n = nominal(rate);
  if (mm > 59 || ss > 59) throw new Error(`bad timecode: ${tc}`);
  if (ff >= n) throw new Error(`timecode ${tc} has more frames than ${n} per second`);
  const totalMin = hh * 60 + mm;
  let frame = (totalMin * 60 + ss) * n + ff;
  if (dropFrame) {
    const drop = dropPerMinute(rate);
    if (ss === 0 && ff < drop && mm % 10 !== 0) throw new Error(`timecode ${tc} is a dropped label`);
    frame -= drop * (totalMin - Math.floor(totalMin / 10));
  }
  return frame;
}

/** Seconds from the first frame to the start of frame `frame`. */
export function timeOfFrame(frame: number, rate: Rate): number {
  return (frame * rate.den) / rate.num;
}

/**
 * The frame showing at `seconds` after the first frame. Browsers report media time rounded to
 * the microsecond (frame 61 at 29.97 is 2.035366 s, which is 60.99998 frames), so a thousandth
 * of a frame of slack keeps a frame's own start time inside it.
 */
export function frameAtTime(seconds: number, rate: Rate): number {
  return Math.max(0, Math.floor((seconds * rate.num) / rate.den + 1e-3));
}
