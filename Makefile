# dailies-room dev helpers. streamlab must be running on :8080 (see its README).
.PHONY: install api web dev ci ci-fast
install:
	cd api && npm ci
	cd web && npm ci

# The API with PGlite on disk and the proxy worker inline: no Postgres needed for dev.
api:
	cd api && DAILIES_DB_URL=pglite:../.data/pglite DAILIES_MEDIA_DIR=../.data/media npm run dev

web:
	cd web && npm run dev

dev:
	$(MAKE) -j2 api web

ci:
	bash ci/run.sh

ci-fast:
	bash ci/run.sh --fast
