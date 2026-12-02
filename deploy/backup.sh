#!/bin/sh
# Daily database backup. Add to cron:  0 3 * * * /opt/cafe-app/deploy/backup.sh
# Then copy /var/backups/cafe-app offsite (for example with rclone to Google Drive) and TEST a restore once.
set -eu
DIR=/var/backups/cafe-app
mkdir -p "$DIR"
# With docker compose:
docker compose -f /opt/cafe-app/docker-compose.yml exec -T db pg_dump -U tabletap tabletap | gzip > "$DIR/tabletap-$(date +%F).sql.gz"
# Keep the last 14 days
find "$DIR" -name 'tabletap-*.sql.gz' -mtime +14 -delete
