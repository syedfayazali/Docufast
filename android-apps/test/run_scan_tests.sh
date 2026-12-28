#!/bin/sh
# Runs the scan engine tests on a computer (needs Java 17+ and Python 3).
cd "$(dirname "$0")"
rm -f /tmp/fs-*; P=""
for x in "18641 ok" "18642 slow" "18643 nojpeg" "18644 busy" "18645 empty" "18646 adf"; do set -- $x; python3 fake_scanner.py $1 $2 & P="$P $!"; done
sleep 1
mkdir -p /tmp/scan && javac -d /tmp/scan ../app/src/main/java/com/docufast/apps/scan/Escl.java ScanTest.java && java -cp /tmp/scan ScanTest; R=$?
kill $P 2>/dev/null; exit $R
