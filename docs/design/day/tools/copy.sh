#!/bin/bash
# Owner: Role 3, Jun Kai.
# copy.sh <name>: starts one more test copy of the kiosk in a network of its own, so several states can run side by side.
# It takes its settings from kiosk-start and holds no login. Needs MySQL running (kiosk-start starts it).
set -e
NAME=$1; HERE="$(cd "$(dirname "$0")" && pwd)"; REPO="$(git -C "$HERE" rev-parse --show-toplevel)"; DIR=${COPIES:-/tmp/kiosk-copies}/$NAME
if [ -f "$DIR/ns.pid" ]; then kill -- -"$(cat "$DIR/ns.pid")" 2>/dev/null || true; sleep 1; fi
rm -rf "$DIR"; mkdir -p "$DIR/app"
git -C "$REPO" archive origin/main | tar -x -C "$DIR/app"
cp -al "$REPO/node_modules" "$DIR/app/node_modules"
eval "$(grep '^export' "$(command -v kiosk-start)")"
export DB_NAME=dp_kiosk_${NAME}_citest MAINTENANCE_TEST_OUTBOX=$DIR/outbox.txt
cd "$DIR/app"
mysql -h127.0.0.1 -uroot -e "DROP DATABASE IF EXISTS $DB_NAME"
mkdir -p uploads/photos uploads/processed logs backend/cache
node tests/ci-db-setup.js >/dev/null; node database/migrate.js up | tail -1
echo 0 > "$DIR/delay"
setsid node "$HERE/relay.js" "$DIR/db.sock" 3306 >/dev/null 2>&1 & echo $! > "$DIR/relay.pid"
export DIR HERE
setsid unshare -n bash -c '
python3 -c "import fcntl,socket,struct; s=socket.socket(); fcntl.ioctl(s,0x8914,struct.pack(\"16sh\",b\"lo\",0x49))"
node "$HERE/relay.js" 3306 "$DIR/db.sock" "$DIR/delay" &
exec node startAll.js' > "$DIR/kiosk.log" 2>&1 &
echo $! > "$DIR/ns.pid"
P=$(cat "$DIR/ns.pid")
for i in $(seq 1 60); do nsenter -t "$P" -n curl -sk -o /dev/null https://localhost:3000/admin && break; sleep 1; done
sleep 2
nsenter -t "$P" -n curl -sk -o /dev/null -w "$NAME admin %{http_code}\n" https://localhost:3000/admin
nsenter -t "$P" -n curl -s -L -o /dev/null -w "$NAME kiosk %{http_code}\n" http://127.0.0.1:3003/feedback
