#!/usr/bin/env bash
# Deploys Office3D to office.inkarma.it over SSH. DEPLOY_HOST is an alias from your own ~/.ssh/config (host, user and key stay out of the repository).
# Copies the app without node_modules, .env, data or tests, installs production dependencies and restarts pm2.
# The server's own .env (keys, SMTP) stays where it is and is never overwritten.
set -euo pipefail
cd "$(dirname "$0")/.."
HOST=${DEPLOY_HOST:-office-inkarma}
DIR=${DEPLOY_DIR:-htdocs/office.inkarma.it}
tar czf - --exclude=node_modules --exclude=.env --exclude=.secrets --exclude=data --exclude=.git --exclude=tests --exclude=test-results \
  --exclude=playwright-report --exclude='*.sqlite*' --exclude=docs/images \
  package.json package-lock.json ecosystem.config.cjs LICENSE README.md server web scripts \
  | ssh "$HOST" "mkdir -p $DIR && tar xzf - -C $DIR"
ssh "$HOST" "source ~/.nvm/nvm.sh >/dev/null && cd $DIR && npm ci --omit=dev --no-audit --no-fund 2>&1 | tail -1 \
  && (pm2 describe office3d >/dev/null 2>&1 && pm2 reload ecosystem.config.cjs --update-env || pm2 start ecosystem.config.cjs) && pm2 save >/dev/null && sleep 2 \
  && curl -fsS http://127.0.0.1:3047/healthz && echo"
