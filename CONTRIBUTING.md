# Contributing

This repository is a published copy of a folder in a private monorepo. Pull requests are welcome:
they are reviewed here and then applied upstream, and the next sync brings them back.

1. Node 22+ and ffmpeg on PATH. Run `make install`.
2. Make the change with a test. The API tests run without streamlab (a stub follows its OpenAPI
   contract) and without Postgres (PGlite).
3. Run `bash ci/run.sh --fast` and make sure it passes. `bash ci/run.sh` adds the live stage when
   a streamlab is running on :8080.
4. Commits follow Conventional Commits with the scope `dailies-room`.
