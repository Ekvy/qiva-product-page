#!/usr/bin/env python3
"""
Creator-Codes für QIVA: eigener Stripe-Rabattcode pro Creatorin, damit man
sieht, wer wie viel verkauft. Kein Zusatztool, alles liegt in Stripe.

    set -a; source .env; set +a
    python3 tools/creator.py add LENA10 "Lena Muster"          # 10 % (Standard)
    python3 tools/creator.py add TOUR15 "Tour 2027" --prozent 15
    python3 tools/creator.py report                            # Verkäufe pro Code
    python3 tools/creator.py stop LENA10                       # Code deaktivieren

Jeder Code bekommt `metadata[creator]` mit dem Namen; daran erkennt `report`
ihn. Die Rabatte hängen an je einem Coupon pro Prozentsatz („Creator 10 %"),
der bei Bedarf angelegt wird. Gilt einmal pro Bestellung, unbegrenzt oft.

Stripe-Eigenheit: Seit API-Version 2025-09 heisst der Parameter
`promotion[coupon]` (mit `promotion[type]=coupon`), nicht mehr `coupon`.
"""
import argparse, base64, json, os, sys, urllib.error, urllib.parse, urllib.request

KEY = os.environ.get("STRIPE_SECRET_KEY") or sys.exit("STRIPE_SECRET_KEY fehlt (set -a; source .env; set +a)")


def call(method, path, params=None):
    data = urllib.parse.urlencode(params or {}, doseq=True)
    url = "https://api.stripe.com/v1/" + path
    if method == "GET" and data:
        url += "?" + data
    req = urllib.request.Request(url, data=data.encode() if method == "POST" else None, method=method)
    req.add_header("Authorization", "Basic " + base64.b64encode((KEY + ":").encode()).decode())
    try:
        with urllib.request.urlopen(req) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit("Stripe: " + json.load(e).get("error", {}).get("message", str(e)))


def every(path, params):
    after = None
    while True:
        p = dict(params, limit=100, **({"starting_after": after} if after else {}))
        page = call("GET", path, p)
        yield from page["data"]
        if not page["has_more"]:
            return
        after = page["data"][-1]["id"]


def coupon_for(percent):
    name = f"Creator {percent:g} %"
    for c in every("coupons", {}):
        if c.get("metadata", {}).get("creator_coupon") == "1" and c["percent_off"] == percent and c["valid"]:
            return c["id"]
    c = call("POST", "coupons", {"percent_off": percent, "duration": "once", "name": name,
                                 "metadata[creator_coupon]": "1"})
    print("Coupon angelegt:", name)
    return c["id"]


def add(code, name, percent):
    code = code.upper()
    pc = call("POST", "promotion_codes", {
        "promotion[type]": "coupon", "promotion[coupon]": coupon_for(percent),
        "code": code, "metadata[creator]": name,
    })
    print(f"{pc['code']} für {name}: {percent:g} % aktiv.")


def creator_codes():
    return [p for p in every("promotion_codes", {}) if p.get("metadata", {}).get("creator")]


def report():
    codes = {p["id"]: p for p in creator_codes()}
    if not codes:
        print("Noch keine Creator-Codes.")
        return
    stats = {pid: {"n": 0, "sum": {}} for pid in codes}
    for s in every("checkout/sessions", {"status": "complete", "expand[]": "data.total_details.breakdown"}):
        for d in ((s.get("total_details") or {}).get("breakdown") or {}).get("discounts", []):
            pid = d["discount"].get("promotion_code")
            if pid in stats:
                stats[pid]["n"] += 1
                cur = s["currency"].upper()
                stats[pid]["sum"][cur] = stats[pid]["sum"].get(cur, 0) + s["amount_total"]
    print(f"{'Code':<12} {'Creatorin':<24} {'aktiv':<6} {'Bestellungen':>12}  Umsatz (nach Rabatt)")
    for pid, p in sorted(codes.items(), key=lambda kv: -stats[kv[0]]["n"]):
        st = stats[pid]
        money = ", ".join(f"{c} {v / 100:.2f}" for c, v in st["sum"].items()) or "0"
        print(f"{p['code']:<12} {p['metadata']['creator']:<24} {'ja' if p['active'] else 'nein':<6} {st['n']:>12}  {money}")
    print("\nErstattete Bestellungen sind mitgezählt.")


def stop(code):
    for p in creator_codes():
        if p["code"] == code.upper():
            call("POST", "promotion_codes/" + p["id"], {"active": "false"})
            print(code.upper(), "deaktiviert.")
            return
    sys.exit("Kein Creator-Code " + code.upper())


ap = argparse.ArgumentParser()
sub = ap.add_subparsers(dest="cmd", required=True)
a = sub.add_parser("add"); a.add_argument("code"); a.add_argument("name"); a.add_argument("--prozent", type=float, default=10)
sub.add_parser("report")
s = sub.add_parser("stop"); s.add_argument("code")
args = ap.parse_args()
if args.cmd == "add":
    add(args.code, args.name, args.prozent)
elif args.cmd == "report":
    report()
else:
    stop(args.code)
