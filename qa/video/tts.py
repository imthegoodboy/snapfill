"""Generate one narration clip per scene (skipping clips already made), retrying transient service errors."""
import json, os, subprocess, sys, time

S = sys.argv[1]  # folder holding venv/ (edge-tts) and qa/node_modules (ffprobe)
n = json.load(open("narration.json", encoding="utf-8"))
tts = os.path.join(S, "venv", "Scripts", "edge-tts.exe")
probe = os.path.join(S, "qa", "node_modules", "ffprobe-static", "bin", "win32", "x64", "ffprobe.exe")
force = set(sys.argv[2:])

def duration(path):
    out = subprocess.run([probe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], capture_output=True, text=True).stdout.strip()
    return float(out) if out else 0.0

durations = {}
for sc in n["scenes"]:
    out = os.path.join("audio", sc["id"] + ".mp3")
    if sc["id"] in force or not os.path.exists(out) or duration(out) < 0.5:
        for attempt in range(6):
            r = subprocess.run([tts, "--voice", n["voice"], f"--rate={n['rate']}", f"--text={sc['text']}", "--write-media", out], capture_output=True, text=True)
            if r.returncode == 0 and duration(out) > 0.5:
                break
            print(f"  {sc['id']}: retry {attempt + 1} ({r.stderr.strip()[-80:]})")
            time.sleep(4 * (attempt + 1))
        else:
            sys.exit(f"{sc['id']} failed")
    durations[sc["id"]] = round(duration(out), 2)
    print(f"{sc['id']:12s} {durations[sc['id']]:6.2f} s")
json.dump(durations, open(os.path.join("audio", "durations.json"), "w"), indent=1)
print("total narration:", round(sum(durations.values()), 1), "s")
