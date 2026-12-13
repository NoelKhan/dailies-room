# Roadmap

## v1 (this release)

- Projects with a start timecode and drop-frame setting; versions uploaded through streamlab.
- A review proxy per version: CFR, 1 s GOP, no B-frames, fMP4 HLS, plus a `frames.json` index.
- Frame-accurate player: frame stepping, SMPTE timecode (23.976 ND, 29.97/59.94 DF), jump to
  timecode, notes pinned to frames with replies and resolve.
- Share links (viewer or commenter, optional expiry, revocable; only a hash is stored).
- Exports: Resolve marker EDL and CSV.

## v2

- Drawings on the frame (annotation layer stored as vectors per note).
- Burned-in or overlay watermarks with the guest's name on share links.
- FCPXML and Avid marker exports.
- Version compare (side by side and wipe) and carrying open notes to the next version.
- Proxy from streamlab's source upload instead of its top HLS rendition (no second-generation encode).
- Notifications when notes arrive; a stale-session cache for streamlab's `/api/auth/me`.
- Playwright tests for the player in CI.
