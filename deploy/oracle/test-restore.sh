#!/bin/bash
# Practice restore, run by hand on the Oracle server:  sudo bash /opt/docufast-print/deploy/oracle/test-restore.sh
# Installs a throw-away PostgreSQL 17 on this machine (local only, not reachable from outside), loads the
# newest backup of each database into it, checks every table's row count, then removes PostgreSQL again.
# The live databases (Supabase) are only read from R2 backups, never touched.
set -u
if [ "$(id -u)" != 0 ]; then echo "run with sudo"; exit 2; fi
export DEBIAN_FRONTEND=noninteractive
echo "== installing a temporary PostgreSQL 17 (about 1 minute)"
apt-get install -y -qq postgresql-17 >/dev/null || { echo "install failed"; exit 1; }
pg_lsclusters
echo "== restoring the newest backups"
( set -a; . /etc/docufast/print.env; set +a; cd /opt/docufast-print && node scripts/test-restore.mjs ); rc=$?
echo "== removing the temporary PostgreSQL"
pg_dropcluster --stop 17 main 2>/dev/null
apt-get purge -y -qq postgresql-17 >/dev/null
rm -rf /var/lib/postgresql/17 /etc/postgresql/17
systemctl is-active postgresql >/dev/null 2>&1 && systemctl stop postgresql
echo "== done (live server untouched). Result: $([ $rc = 0 ] && echo PASSED || echo 'FAILED, send this output to Claude')"
exit $rc
