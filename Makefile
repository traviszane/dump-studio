PYTHON ?= python3
VENV   := .venv
PY     := $(VENV)/bin/python
MODEL_URL := https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite
MODEL  := src/dump_studio/assets/models/blaze_face_short_range.tflite

.PHONY: setup run test build browser clean

setup: ## One-time: venv, Python deps, web deps, face model, pre-commit test hook
	@$(PYTHON) -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else "Python 3.11+ required")'
	@command -v ffmpeg >/dev/null || { echo "ffmpeg missing: brew install ffmpeg"; exit 1; }
	$(PYTHON) -m venv $(VENV)
	$(PY) -m pip install --quiet --upgrade pip
	$(PY) -m pip install --quiet -e ".[dev]"
	@mkdir -p $(dir $(MODEL)); [ -f $(MODEL) ] || curl -fsSL -o $(MODEL) $(MODEL_URL)
	@if command -v npm >/dev/null; then cd web && npm install --silent; fi
	@if [ -d .git ]; then git config core.hooksPath .githooks && echo "Pre-commit hook enabled (runs make test)."; fi

run: ## Start Dump Studio at http://127.0.0.1:8765 (builds the UI first if needed)
	@[ -f src/dump_studio/static/index.html ] || $(MAKE) build
	$(PY) -m dump_studio.server

test: ## All tests, offline
	$(PY) -m pytest

build: ## Build the web UI into src/dump_studio/static/
	cd web && npm run build

browser: ## Build the browser-only Look Lab into browser/dist/index.html (one file, no server)
	$(PY) browser/build.py

clean:
	rm -rf $(VENV) .pytest_cache src/*.egg-info src/dump_studio/static web/node_modules
