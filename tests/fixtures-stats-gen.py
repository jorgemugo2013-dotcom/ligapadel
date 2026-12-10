# Datos de prueba deterministas + resultados de referencia calculados de forma independiente (fórmulas del Excel).
import json, random, datetime
random.seed(7)
today = datetime.date.today()
P = [("p%d" % i, n) for i, n in enumerate(["Ana","Luis","Pablo","Marta","Carlos","Lucía"], 1)]
players = [{"id": pid, "name": n, "initialElo": 1000 if pid != "p4" else 1050, "playsToday": True, "sortIndex": i, "createdAt": i} for i, (pid, n) in enumerate(P)]
matches = []
for i in range(48):
    d = today - datetime.timedelta(days=int(70 - i * 1.45))
    ids = random.sample([p[0] for p in P], 4)
    sa, sb = random.choice([(2,0),(2,1),(1,2),(0,2),(3,0),(1,1)])
    matches.append({"id": "m%02d" % i, "date": d.isoformat(), "createdAt": 1000 + i, "a1": ids[0], "a2": ids[1], "b1": ids[2], "b2": ids[3], "setsA": sa, "setsB": sb})
K, BONUS = 32, 0.25
elo = {p["id"]: float(p["initialElo"]) for p in players}
hist = {pid: [elo[pid]] for pid in elo}
rows = []
for m in sorted(matches, key=lambda m: (m["date"], m["createdAt"])):
    ea = (elo[m["a1"]] + elo[m["a2"]]) / 2; eb = (elo[m["b1"]] + elo[m["b2"]]) / 2
    prob = 1 / (1 + 10 ** ((eb - ea) / 400)); mult = 1 + BONUS * (max(abs(m["setsA"] - m["setsB"]), 1) - 1)
    s = 1 if m["setsA"] > m["setsB"] else 0 if m["setsA"] < m["setsB"] else 0.5
    d = K * mult * (s - prob)
    rows.append((m, d, s))
    for pid in (m["a1"], m["a2"]): elo[pid] += d; hist[pid].append(elo[pid])
    for pid in (m["b1"], m["b2"]): elo[pid] -= d; hist[pid].append(elo[pid])
def period_from(key):
    if key == "7d": return (today - datetime.timedelta(days=6)).isoformat()
    if key == "30d": return (today - datetime.timedelta(days=29)).isoformat()
    if key == "mes": return today.replace(day=1).isoformat()
    return None
ref = {"elo": {k: round(v, 6) for k, v in elo.items()}, "max": {k: round(max(v), 6) for k, v in hist.items()}, "periods": {}}
for key in ["7d", "30d", "mes", "all"]:
    f = period_from(key); out = {}
    for pid, _ in P:
        seq = []; diff = 0; partners = {}
        for m, d, s in rows:
            if f and m["date"] < f: continue
            if pid in (m["a1"], m["a2"]): side = "A"; partner = m["a2"] if m["a1"] == pid else m["a1"]; delta = d; res = "V" if s == 1 else "D" if s == 0 else "E"
            elif pid in (m["b1"], m["b2"]): side = "B"; partner = m["b2"] if m["b1"] == pid else m["b1"]; delta = -d; res = "V" if s == 0 else "D" if s == 1 else "E"
            else: continue
            seq.append(res); diff += delta
            pp = partners.setdefault(partner, [0, 0]); pp[0] += 1; pp[1] += res == "V"
        bw = bl = cw = cl = 0
        for x in seq:
            if x == "V": cw += 1; cl = 0
            elif x == "D": cl += 1; cw = 0
            else: cw = cl = 0
            bw = max(bw, cw); bl = max(bl, cl)
        out[pid] = {"played": len(seq), "wins": seq.count("V"), "losses": seq.count("D"), "draws": seq.count("E"), "eloDiff": round(diff, 6), "bestWin": bw, "worstLoss": bl}
    ref["periods"][key] = out
json.dump({"backup": {"app": "padel-elo", "version": 1, "players": players, "matches": matches, "settings": {"k": 32, "bonus": 0.25, "balanced": True}}, "ref": ref}, open(__import__("os").path.join(__import__("os").path.dirname(__file__), "fixtures-stats.json"), "w"), ensure_ascii=False, indent=1)
print("partidos", len(matches), "elo", ref["elo"])
