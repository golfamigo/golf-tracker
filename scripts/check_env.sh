#!/usr/bin/env bash
set -u
cd "$(dirname "$0")/.." || exit 1
bad=0
check() {
  printf '\n[%s]\n' "$1"
  "$@" || { echo "FAIL $1"; bad=1; return 1; }
}
uname -sm
if [[ -d .tools/toolchain-gccmingw32/bin ]]; then
  export PATH="$PWD/.tools/toolchain-gccmingw32/bin:$PATH"
fi
if [[ -d "$HOME/.platformio/penv/Scripts" ]]; then
  export PATH="$HOME/.platformio/penv/Scripts:$PATH"
fi
for tool in git node npm pio; do
  check "$tool" --version
done
check node -e 'if (Number(process.versions.node.split(".")[0]) < 20) process.exit(1)'
for module in backend cad; do
  py="$module/.venv/bin/python"
  if [[ -f "$module/.venv/Scripts/python.exe" ]]; then
    py="$module/.venv/Scripts/python.exe"
  fi
  check "$py" -c 'import sys; print(sys.version); assert sys.version_info >= (3,11)'
  if [[ "$module" == backend ]]; then
    check "$py" -c 'import fastapi,geoalchemy2,sqlalchemy,psycopg; print("FastAPI", fastapi.__version__)'
  else
    check "$py" -c 'import build123d; print("build123d", build123d.__version__)'
  fi
done
check g++ --version
check ssh -o BatchMode=yes -o ConnectTimeout=8 vps 'bash -se' <<'REMOTE'
config=$(docker compose ls --format json | python3 -c 'import json,sys; print(next(p["ConfigFiles"] for p in json.load(sys.stdin) if p["Name"]=="golf-tracker"))')
test -f "$config"
cd "$(dirname "$config")"
docker compose version
docker compose config --quiet
docker compose ps
docker compose exec -T postgres pg_isready -U postgres -d golf </dev/null
docker compose exec -T backend python main.py </dev/null
docker compose exec -T backend python - <<'PY'
import json
from urllib.request import urlopen
for url, marker in (
    ("http://golf-api:8000/health", b"Hello Golf Tracker"),
    ("http://golf-ui:3000/", b"Golf Tracker"),
):
    with urlopen(url, timeout=12) as response:
        body = response.read()
        if response.status != 200 or marker not in body:
            raise SystemExit("Unexpected response from " + url)
        if url.endswith("/health"):
            health = json.loads(body)
            if (health["status"] != "ok" or health["postgresql"] != "connected"
                    or not health["postgis_version"]):
                raise SystemExit("Database health check failed")
            print(health)
        print(url, response.status)
PY
REMOTE
exit "$bad"
