# RH Monitor — firmware, Worker, and local web app.
#
#   make setup                 create .env (if needed), install deps + PlatformIO, generate .dev.vars
#   make pio-install           install the PlatformIO `pio` CLI (idempotent)
#   make secrets DEVICE=garage generate firmware/src/secrets.h from .env
#   make build DEVICE=garage   compile firmware (PlatformIO)
#   make upload DEVICE=garage [PORT=/dev/ttyUSB0]   (PORT auto-detected)
#   make monitor [PORT=/dev/ttyUSB0]
#   make ports                 list attached USB serial ports
#   make dev-vars              .env -> worker/.dev.vars
#   make worker-dev            local Worker at http://localhost:8787
#   make worker-test           unit + workerd integration tests
#   make worker-secrets        push RH_DEVICES / RH_READ_TOKEN to Cloudflare
#   make worker-deploy         deploy (custom domain from RH_API_URL)
#   make web-dev               Vite dev server at http://localhost:5173 (proxy target from
#                              RH_API_URL; override with RH_API_URL=http://localhost:8787)
#   make web-build             type-check + production bundle
#   make simulate [DEVICE=garage] [INTERVAL=5]
#   make smoke                 health + ingest + history against RH_API_URL
#   make test                  worker + web tests
#
# wrangler, vite, etc. are local devDependencies; no global install needed.
DEVICE      ?= attic
INTERVAL    ?= 5
UPLOAD_PORT ?=
# Auto-detect the attached board so upload/monitor work when it is not
# /dev/ttyUSB0 (e.g. ttyUSB1 or ttyACM0). Prefer stable by-id links. Do NOT
# fall back to a hard-coded port: leaving PORT empty lets
# scripts/require-serial-port.sh explain a missing/charge-only cable instead of
# handing esptool a nonexistent device.
PORT        ?= $(or $(UPLOAD_PORT),$(firstword $(wildcard /dev/serial/by-id/*) $(wildcard /dev/ttyUSB* /dev/ttyACM* /dev/ttyCH343USB*)))

.PHONY: help setup pio-install secrets build upload monitor check ports dev-vars worker-dev worker-test \
        worker-secrets worker-deploy worker-logs web-dev web-build simulate smoke test clean

help:
	@echo "Targets:"
	@echo "  make setup                     create .env, install worker/web deps + PlatformIO, generate .dev.vars"
	@echo "  make pio-install               install PlatformIO's pio CLI (skipped if present)"
	@echo "  make secrets DEVICE=attic     write firmware/src/secrets.h from .env"
	@echo "  make build DEVICE=attic       compile firmware (PlatformIO)"
	@echo "  make upload DEVICE=attic [PORT=/dev/ttyUSB0]   (auto-detects the port)"
	@echo "  make monitor [PORT=/dev/ttyUSB0]"
	@echo "  make ports                     list attached USB serial ports"
	@echo "  make dev-vars                  .env -> worker/.dev.vars"
	@echo "  make worker-dev                local Worker at http://localhost:8787"
	@echo "  make worker-test               worker unit + integration tests"
	@echo "  make worker-secrets            push device registry + read token"
	@echo "  make worker-deploy             deploy Worker (+ custom domain)"
	@echo "  make worker-logs               tail deployed Worker logs"
	@echo "  make web-dev                   local web app at http://localhost:5173 (proxy -> RH_API_URL)"
	@echo "  make web-build                 type-check + bundle the web app"
	@echo "  make simulate [DEVICE=...] [INTERVAL=...]"
	@echo "  make smoke                     curl health/ingest/devices/history"
	@echo "  make test                      worker + web tests"
	@echo "  make clean                     remove build output"

setup:
	@if [ ! -f .env ]; then ./scripts/init-env.sh; else echo ".env already exists"; fi
	npm install --prefix worker
	npm install --prefix web
	./scripts/gen-dev-vars.py
	@if [ "$${SKIP_PIO:-0}" = "1" ]; then \
		echo "skipping PlatformIO install (SKIP_PIO=1)"; \
	else \
		./scripts/install-pio.sh; \
	fi
	@echo "setup done — edit .env (WiFi + device names), then make secrets DEVICE=$(DEVICE)"

pio-install:
	./scripts/install-pio.sh

secrets:
	./scripts/gen-secrets.py $(DEVICE) --force

build: secrets pio-install
	cd firmware && pio run

upload: secrets pio-install
	@port=$$(./scripts/require-serial-port.sh "$(PORT)") || exit 1; \
	echo "Flashing via $$port"; \
	cd firmware && pio run -t upload --upload-port "$$port"

monitor: pio-install
	@port=$$(./scripts/require-serial-port.sh "$(PORT)") || exit 1; \
	cd firmware && pio device monitor --port "$$port" -b 115200

check: pio-install
	@port=$$(./scripts/require-serial-port.sh "$(PORT)") || exit 1; \
	echo "Using serial port: $$port"; \
	ls -l "$$port"

ports:
	@./scripts/require-serial-port.sh --list

dev-vars:
	./scripts/gen-dev-vars.py

worker-dev:
	npm run dev --prefix worker

worker-test:
	npm test --prefix worker
	npm run test:workers --prefix worker

worker-secrets:
	bash scripts/worker-secrets.sh

worker-deploy:
	bash scripts/worker-deploy.sh

worker-logs:
	npm run tail --prefix worker

web-dev:
	npm run dev --prefix web

web-build:
	npm run build --prefix web

simulate:
	./scripts/simulate.py --url $${RH_API_URL:-http://localhost:8787} --device $(DEVICE) --interval $(INTERVAL)

smoke:
	bash scripts/smoke.sh

test: worker-test
	npm test --prefix web

clean:
	rm -rf firmware/.pio worker/dist worker/.wrangler web/dist /tmp/rh-monitor-sketch scripts/__pycache__
