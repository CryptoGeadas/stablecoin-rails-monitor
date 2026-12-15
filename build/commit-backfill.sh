#!/usr/bin/env bash
# Sends the rows of a backfill part to main: after each day, and once more at the end of the part.
# If main moved, the rows are added to it again (build/merge-rows.mjs), never text-merged. Whatever
# fails, the folder goes back to the commit that holds this part's rows, so they go with the next try.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
mine=""
finish() {
  code=$?
  if [ "$code" != 0 ] && [ -n "$mine" ]; then git reset -q --hard "$mine"; fi
  rm -rf "$tmp"
  exit "$code"
}
trap finish EXIT
# a connection that stops answering is an error after a minute, not a wait without end
export GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=60
git config user.name "rails-monitor-bot"
git config user.email "actions@users.noreply.github.com"

base="$(git merge-base HEAD origin/main)"
for f in rails chains cctp supply capacity; do
  if git cat-file -e "$base:history/$f.jsonl" 2>/dev/null; then git show "$base:history/$f.jsonl" > "$tmp/$f-base.jsonl"; else : > "$tmp/$f-base.jsonl"; fi
  if [ -f "history/$f.jsonl" ]; then cp "history/$f.jsonl" "$tmp/$f-ours.jsonl"; else : > "$tmp/$f-ours.jsonl"; fi
done
if [ -f history/incidents.json ]; then cp history/incidents.json "$tmp/incidents.json"; else : > "$tmp/incidents.json"; fi
if [ -f history/not-read.json ]; then cp history/not-read.json "$tmp/not-read.json"; fi

commit() { git add -A history site/data; git diff --cached --quiet || git commit -q -m "data: backfill ($(date -u +%FT%TZ))"; }
node build/check-data.mjs # never commit a history or page data that does not pass the checks
commit
mine="$(git rev-parse HEAD)"
for try in 1 2 3 4; do
  if [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ]; then echo "nothing new to send"; exit 0; fi
  if git push -q origin HEAD:main; then exit 0; fi
  if [ "$try" = 4 ]; then break; fi
  echo "main moved: adding the rows of this part to the latest main (try $try)"
  git fetch -q origin main
  git reset -q --hard origin/main
  if [ -f "$tmp/not-read.json" ]; then cp "$tmp/not-read.json" history/not-read.json; fi
  node build/merge-rows.mjs "$tmp/rails-base.jsonl" "$tmp/rails-ours.jsonl" "$tmp/chains-base.jsonl" "$tmp/chains-ours.jsonl" "$tmp/incidents.json" "$tmp/cctp-base.jsonl" "$tmp/cctp-ours.jsonl" "$tmp/supply-base.jsonl" "$tmp/supply-ours.jsonl" "$tmp/capacity-base.jsonl" "$tmp/capacity-ours.jsonl"
  commit
done
echo "::error::the backfill rows could not be pushed after 4 tries"
exit 1
