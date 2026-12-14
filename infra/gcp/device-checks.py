"""Formats phone-check reports (JSON lines on stdin). Used by device-checks.sh."""
import json
import sys

n, code = int(sys.argv[1]), sys.argv[2]
rows = [json.loads(line) for line in sys.stdin if line.strip()]
rows = [r for r in rows if not code or r["code"] == code][-n:]
for r in rows:
    sc = r["screen"]
    print("\n== %s  %s  verdict: %s  screen %sx%s @%sx" % (r["code"], r["at"], r["verdict"], sc["width"], sc["height"], sc["dpr"]))
    print("   " + r["userAgent"][:160])
    for s in r["steps"]:
        print("   %s  %-22s %s  (%s ms)" % ("PASS" if s["ok"] else "FAIL", s["name"], s["detail"][:100], s["ms"]))
if not rows:
    print("no reports yet")
