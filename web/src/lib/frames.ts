// Frame-accurate playback maths for the review player. The proxy is CFR with a known first_pts,
// so a media time maps to exactly one frame, and seeking to the middle of a frame lands on it
// whatever rounding the browser applies.
import { framesToTimecode, frameAtTime, timeOfFrame, timecodeToFrames, type Rate } from './timecode';

export interface FrameIndex {
  version: number;
  fps: Rate;
  gop: number;
  frame_count: number;
  first_pts: number;
  duration_s: number;
  width: number;
  height: number;
  keyframes?: number[];
}

export interface TimecodeMode {
  drop_frame: boolean;
  start_frame: number;
}

const clamp = (f: number, index: FrameIndex): number => Math.min(Math.max(0, f), Math.max(0, index.frame_count - 1));

/** The frame shown at the video element's media time. */
export function frameAtMediaTime(mediaTime: number, index: FrameIndex): number {
  return clamp(frameAtTime(Math.max(0, mediaTime - index.first_pts), index.fps), index);
}

/** The media time to seek to so that `frame` is shown: the middle of the frame. */
export function seekTimeForFrame(frame: number, index: FrameIndex): number {
  return timeOfFrame(clamp(frame, index) + 0.5, index.fps) + index.first_pts;
}

/** The SMPTE label for a 0-based frame of the version. */
export function timecodeLabel(frame: number, index: FrameIndex, mode: TimecodeMode): string {
  return framesToTimecode(mode.start_frame + frame, index.fps, mode.drop_frame);
}

/** A typed timecode back to a 0-based frame, or null if it is malformed or outside the clip. */
export function frameFromTimecode(text: string, index: FrameIndex, mode: TimecodeMode): number | null {
  try {
    const f = timecodeToFrames(text, index.fps, mode.drop_frame) - mode.start_frame;
    return f >= 0 && f < index.frame_count ? f : null;
  } catch {
    return null;
  }
}
