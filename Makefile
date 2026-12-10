# RH Monitor — firmware, Worker, and local web app.
#
#   make setup                 create .env (if needed), install deps, generate .dev.vars
#   make secrets DEVICE=garage generate firmware/src/secrets.h from .env
#   make build DEVICE=garage   compile firmware (PlatformIO)
#   make upload DEVICE=garage PORT=/dev/ttyUSB0
#   make monitor PORT=/dev/ttyUSB0
#   make dev-vars              .env -> worker/.dev.vars
#   make worker-dev            local Worker at http://localhost:8787
#   make worker-test           unit + workerd integration tests
#   make worker-secrets        push RH_DEVICES / RH_READ_TOKEN to Cloudflare
#   make worker-deploy         deploy (custom domain from RH_API_URL)
#   make web-dev               Vite dev server at http://localhost:5173 (local Worker)
#   make web-build             type-check + production bundle
#   make simulate [DEVICE=garage] [INTERVAL=5]
#   make smoke                 health + ingest + history against RH_API_URL
#   make test                  worker + web tests
#
# wrangler, vite, etc. are local devDependencies; no global install needed.
DEVICE   ?= garage
INTERVAL ?= 5
PORT     ?= $(firstword $(wildcard /dev/ttyUSB* /dev/ttyACM*) /dev/ttyUSB0)

.PHONY: help setup secrets build upload monitor check dev-vars worker-dev worker-test \
        worker-secrets worker-deploy worker-logs web-dev web-build simulate smoke test clean

help:
	@echo "Targets:"
	@echo "  make setup                     create .env, install worker/web deps, generate .dev.vars"
	@echo "  make secrets DEVICE=garage     write firmware/src/secrets.h from .env"
	@echo "  make build DEVICE=garage       compile firmware (PlatformIO)"
	@echo "  make upload DEVICE=garage [PORT=/dev/ttyUSB0]"
	@echo "  make monitor [PORT=/dev/ttyUSB0]"
	@echo "  make dev-vars                  .env -> worker/.dev.vars"
	@echo "  make worker-dev                local Worker at http://localhost:8787"
	@echo "  make worker-test               worker unit + integration tests"
	@echo "  make worker-secrets            push device registry + read token"
	@echo "  make worker-deploy             deploy Worker (+ custom domain)"
	@echo "  make worker-logs               tail deployed Worker logs"
	@echo "  make web-dev                   local web app at http://localhost:5173"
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
	@echo "setup done — edit .env (WiFi + device names), then make secrets DEVICE=$(DEVICE)"

secrets:
	./scripts/gen-secrets.py $(DEVICE) --force

build: secrets
	cd firmware && pio run

upload: secrets
	cd firmware && pio run -t upload --upload-port $(PORT)

monitor:
	cd firmware && pio device monitor --port $(PORT) -b 115200

check:
	@command -v pio >/dev/null || (echo "PlatformIO missing: pip install platformio"; exit 1)
	@ls -l $(PORT) || (echo "No serial port at $(PORT); plug in a USB data cable"; exit 1)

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
	RH_API_URL=$${RH_API_URL:-http://localhost:8787} npm run dev --prefix web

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
