"""Edits the recorded frames + narration into the final demo video.

- each camera segment becomes a constant-30 fps clip (frames held for their real on-screen time)
- a segment ends at its last frame or when its narration ends, whichever is later (drops idle waiting)
- segments are joined with short crossfades
- every narration clip starts with its scene; voice is loudness-normalised; fade in/out at the ends
"""
import json, os, subprocess, sys

FFMPEG = os.environ.get("FFMPEG") or os.path.join(os.path.dirname(__file__), "..", "node_modules", "ffmpeg-static", "ffmpeg.exe")
OUT = sys.argv[1] if len(sys.argv) > 1 else "snapfill-demo.mp4"
XF = 0.5          # crossfade between segments (s)
LEAD = 0.15       # voice starts this long after its scene
FPS = 30

tl = json.load(open("timeline.json", encoding="utf-8"))
durs = json.load(open("audio/durations.json", encoding="utf-8"))
frames, scenes, segments = tl["frames"], tl["scenes"], tl["segments"]

def run(args):
    r = subprocess.run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", *args], capture_output=True, text=True)
    if r.returncode:
        sys.exit(r.stderr[-2000:])

seg_files, seg_lens = [], []
for seg in segments:
    fs = sorted((f for f in frames if f["segment"] == seg["index"]), key=lambda f: f["ts"])
    sc = [s for s in scenes if s["segment"] == seg["index"]]
    start = seg["start"]
    narr_end = max(s["start"] + LEAD + durs[s["id"]] + 0.35 for s in sc)
    end = min(seg["end"], max(fs[-1]["ts"] + 0.4, narr_end))
    lines = ["ffconcat version 1.0"]
    for i, f in enumerate(fs):
        t_from = start if i == 0 else f["ts"]
        t_to = fs[i + 1]["ts"] if i + 1 < len(fs) else end
        if t_to <= t_from:
            continue
        lines += [f"file '{f['file']}'", f"duration {t_to - t_from:.4f}"]
    lines.append(f"file '{fs[-1]['file']}'")
    lst = f"seg{seg['index']}.txt"
    open(lst, "w").write("\n".join(lines) + "\n")
    mp4 = f"seg{seg['index']}.mp4"
    run(["-f", "concat", "-safe", "0", "-i", lst,
         "-vf", f"fps={FPS},scale=1920:1080:flags=lanczos,format=yuv420p",
         "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-r", str(FPS), mp4])
    seg_files.append(mp4)
    seg_lens.append(end - start)
    seg["cut_end"] = end
    print(f"segment {seg['index']}: {len(fs)} frames, {end - start:6.2f} s")

# where each segment starts in the final cut (crossfades overlap neighbours)
offsets, t = [], 0.0
for i, L in enumerate(seg_lens):
    offsets.append(t)
    t += L - (XF if i < len(seg_lens) - 1 else 0)
total = t

inputs, filters = [], []
for f in seg_files:
    inputs += ["-i", f]
v = "[0:v]"
for i in range(1, len(seg_files)):
    off = offsets[i]
    filters.append(f"{v}[{i}:v]xfade=transition=fade:duration={XF}:offset={off:.3f}[v{i}]")
    v = f"[v{i}]"
filters.append(f"{v}fade=t=in:st=0:d=0.6,fade=t=out:st={total - 1.2:.3f}:d=1.2[vout]")

audio_labels = []
for k, s in enumerate(scenes):
    seg = next(x for x in segments if x["index"] == s["segment"])
    at = offsets[seg["index"]] + (s["start"] - seg["start"]) + LEAD
    idx = len(seg_files) + k
    inputs += ["-i", os.path.join("audio", s["id"] + ".mp3")]
    ms = int(at * 1000)
    filters.append(f"[{idx}:a]aresample=48000,adelay={ms}|{ms}[a{k}]")
    audio_labels.append(f"[a{k}]")
    print(f"  voice {s['id']:12s} at {at:6.2f} s")
filters.append(
    f"{''.join(audio_labels)}amix=inputs={len(audio_labels)}:normalize=0,"
    f"loudnorm=I=-16:TP=-1.5:LRA=11,apad,atrim=0:{total:.3f},afade=t=out:st={total - 1.0:.3f}:d=1.0[aout]"
)

run([*inputs, "-filter_complex", ";".join(filters), "-map", "[vout]", "-map", "[aout]",
     "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-r", str(FPS),
     "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", OUT])
print(f"wrote {OUT}: {total:.1f} s")
