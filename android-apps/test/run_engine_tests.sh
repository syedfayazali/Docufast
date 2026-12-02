#!/bin/sh
# Runs the printing engine tests on a computer (needs Java 17+ and Python 3).
cd "$(dirname "$0")"
rm -f /tmp/fp-*.json; P=""
for x in "pdf 18631" "pwg 18632" "urf 18633" "jam 18634" "none 18635"; do set -- $x; python3 fake_printer.py $1 $2 /tmp/fp-$1.json & P="$P $!"; done
sleep 1
mkdir -p /tmp/engine && javac -d /tmp/engine $(grep -L "import android" ../app/src/main/java/com/docufast/apps/print/*.java) EngineTest.java && java -cp /tmp/engine EngineTest; R=$?
kill $P 2>/dev/null; exit $R
