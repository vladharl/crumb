#!/usr/bin/env python3
# Runs the product map prompts against an OpenAI-compatible endpoint, the way
# Crumb's aistackChat does. Env: AISTACK_BASE_URL, AISTACK_API_KEY, AISTACK_MODEL,
# AISTACK_REASONING_EFFORT (optional). Writes results.json next to this file.
import json, os, sys, time, urllib.request, re
here = os.path.dirname(os.path.abspath(__file__))
P = json.load(open(os.path.join(here, "prompts.json")))
base = os.environ["AISTACK_BASE_URL"].rstrip("/")
key = os.environ.get("AISTACK_API_KEY", "")
model = os.environ["AISTACK_MODEL"]
effort = os.environ.get("AISTACK_REASONING_EFFORT")
def chat(prompt, max_tokens, temperature):
    body = {"model": model, "max_tokens": max_tokens, "temperature": temperature, "tools_enabled": False,
            "messages": [{"role": "user", "content": prompt}]}
    if effort: body["reasoning_effort"] = effort
    req = urllib.request.Request(base + "/chat/completions", data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + key})
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=600) as r: data = json.load(r)
    except Exception as e:
        return {"error": repr(e), "seconds": round(time.time() - t, 1)}
    msg = (data.get("choices") or [{}])[0].get("message", {})
    text = re.sub(r"<think>[\s\S]*?</think>", "", msg.get("content") or "").strip()
    return {"text": text, "seconds": round(time.time() - t, 1), "usage": data.get("usage"), "finish": (data.get("choices") or [{}])[0].get("finish_reason")}
out = {"model": model, "base": base, "effort": effort, "runs": []}
for name, n in (("scan_3k", 2), ("place_ids", 2), ("place_names", 2)):
    for i in range(n):
        p = P[name]
        r = chat(p["prompt"], p["max_tokens"], p["temperature"])
        r["kind"] = name
        out["runs"].append(r)
        print(name, i + 1, r.get("seconds"), "s", r.get("finish"), r.get("error", ""), file=sys.stderr)
json.dump(out, open(os.path.join(here, "results2.json"), "w"), indent=1)
print("wrote", os.path.join(here, "results2.json"))
