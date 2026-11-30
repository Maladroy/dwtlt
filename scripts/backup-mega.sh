#!/usr/bin/env sh
# Tiered backup of the project source to a rclone remote (Mega).
#
# Keeps BACKUP_DAILY_KEEP daily, BACKUP_WEEKLY_KEEP weekly (taken on Sundays) and
# BACKUP_MONTHLY_KEEP monthly (taken on the 1st) archives. A bad change that goes
# unnoticed for days or weeks therefore cannot push out every clean copy.
#
# Git history is the real source of truth for the code; this protects against
# losing the GitHub account/repository itself.
set -eu

SOURCE_DIR="${SOURCE_DIR:-$(pwd)}"
RCLONE_REMOTE="${RCLONE_REMOTE:-mega:tower-of-lang-son-backups}"
DAILY_KEEP="${BACKUP_DAILY_KEEP:-7}"
WEEKLY_KEEP="${BACKUP_WEEKLY_KEEP:-8}"
MONTHLY_KEEP="${BACKUP_MONTHLY_KEEP:-12}"

for n in "${DAILY_KEEP}" "${WEEKLY_KEEP}" "${MONTHLY_KEEP}"; do
  case "${n}" in
    '' | *[!0-9]*) echo "Retention values must be positive integers (got '${n}')." >&2; exit 1 ;;
  esac
  [ "${n}" -ge 1 ] || { echo "Retention values must be >= 1." >&2; exit 1; }
done

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TMP_ARCHIVE="/tmp/tower-of-lang-son-${TIMESTAMP}.tar.gz"
trap 'rm -f "${TMP_ARCHIVE}"' EXIT

# Back up only what exists (a missing optional file must not break the backup).
cd "${SOURCE_DIR}"
set --
for p in package.json package-lock.json bun.lock tsconfig.json vite.config.ts index.html metadata.json \
         server.ts server src public scripts .github \
         Dockerfile docker-compose.yml .dockerignore .gitignore .env.example; do
  if [ -e "${p}" ]; then
    set -- "$@" "${p}"
  else
    echo "note: ${p} not present, skipping"
  fi
done
[ "$#" -gt 0 ] || { echo "Nothing to back up." >&2; exit 1; }

echo "Creating backup archive..."
tar -czf "${TMP_ARCHIVE}" \
  --exclude="node_modules" \
  --exclude=".git" \
  --exclude="dist" \
  --exclude=".env" \
  --exclude=".env.local" \
  --exclude=".rclone.conf" \
  --exclude="*.pem" \
  --exclude="*.key" \
  "$@"

rclone mkdir "${RCLONE_REMOTE}"

upload() { # $1 = tier name
  name="tower-of-lang-son-$1-${TIMESTAMP}.tar.gz"
  echo "Uploading ${name} to ${RCLONE_REMOTE}..."
  rclone copyto "${TMP_ARCHIVE}" "${RCLONE_REMOTE}/${name}" --transfers=1 --checkers=2
  # Never prune unless the new archive is really there.
  rclone lsf "${RCLONE_REMOTE}" --files-only --include "${name}" | grep -qx "${name}" \
    || { echo "Upload of ${name} could not be verified; aborting before any pruning." >&2; exit 1; }
}

prune() { # $1 = tier name, $2 = how many to keep
  files="$(rclone lsf "${RCLONE_REMOTE}" --files-only --include "tower-of-lang-son-$1-*.tar.gz" | sort -r)"
  count=0
  for f in ${files}; do
    count=$((count + 1))
    if [ "${count}" -gt "$2" ]; then
      echo "Pruning old $1 backup: ${f}"
      rclone deletefile "${RCLONE_REMOTE}/${f}"
    fi
  done
}

upload daily
[ "$(date -u +%u)" = "7" ] && upload weekly
[ "$(date -u +%d)" = "01" ] && upload monthly

prune daily "${DAILY_KEEP}"
prune weekly "${WEEKLY_KEEP}"
prune monthly "${MONTHLY_KEEP}"

echo "Backup completed (keeping ${DAILY_KEEP} daily / ${WEEKLY_KEEP} weekly / ${MONTHLY_KEEP} monthly)."
