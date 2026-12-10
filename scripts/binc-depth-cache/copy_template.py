#!/usr/bin/env python3
"""Download the NF v030 depth caches. One file, Python 3 standard library only, no account or key needed.

  python3 copy.py <destination-folder>                      everything in this file, priority shots first
  python3 copy.py <destination-folder> --list               what is here (shots, frame ranges, sizes), downloads nothing
  python3 copy.py <destination-folder> --shots nf-41,nf-56  only these shots
  python3 copy.py <destination-folder> --parts depth,report only these parts (report, depth, raw, med, fwd)
  python3 copy.py <destination-folder> --verify-only        check what is already downloaded, download nothing

Files land in <destination-folder>/<shot>/depth_cache/... with their original names. Safe to stop and run again:
files that are already complete are skipped. A summary and REPORT.txt are written at the end.
"""
import argparse, base64, hashlib, json, os, sys, time, urllib.request, urllib.error, zlib

MANIFEST_B64 = "@@MANIFEST@@"
M = json.loads(zlib.decompress(base64.b64decode(MANIFEST_B64)).decode())
PRIORITY = ["nf-41", "nf-56", "nf-62", "nf-82", "nf-83"]
PART_ORDER = ["report", "depth", "raw", "med", "fwd"]

def human(n):
    for u in ("B", "KB", "MB", "GB", "TB"):
        if n < 1024 or u == "TB":
            return ("%d %s" % (n, u)) if u == "B" else ("%.1f %s" % (n, u))
        n /= 1024.0

def shots_in(files):
    s = sorted({f["shot"] for f in files}, key=lambda x: (x not in PRIORITY, PRIORITY.index(x) if x in PRIORITY else 0, int(x.split("-")[1])))
    return s

def frame_of(f):
    try: return int(os.path.splitext(os.path.basename(f["rel"]))[0])
    except ValueError: return None

def expected(shot):
    e = M.get("expected", {}).get(shot)
    return (e["first"], e["last"]) if e else None

def md5_of(path):
    h = hashlib.md5()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def target_path(dest, f):
    return os.path.join(dest, f["shot"], "depth_cache", *f["rel"].split("/"))

def complete(path, f):
    return os.path.isfile(path) and os.path.getsize(path) == f["size"]

def download(f, path, retries):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    part = path + ".part"
    last = ""
    for attempt in range(1, retries + 1):
        try:
            h = hashlib.md5()
            with urllib.request.urlopen(urllib.request.Request(f["url"], headers={"User-Agent": "nf-depth-cache/1"}), timeout=120) as r, open(part, "wb") as out:
                while True:
                    b = r.read(1 << 20)
                    if not b: break
                    out.write(b); h.update(b)
            if os.path.getsize(part) != f["size"]:
                raise IOError("size %d, expected %d" % (os.path.getsize(part), f["size"]))
            if f.get("md5") and h.hexdigest() != f["md5"]:
                raise IOError("checksum mismatch")
            os.replace(part, path)
            return True, ""
        except urllib.error.HTTPError as e:
            last = "HTTP %d" % e.code
            if e.code in (401, 403): return False, last + " (links expired or refused: ask for a fresh copy.py)"
        except Exception as e:
            last = str(e)[:120]
        time.sleep(min(2 * attempt, 10))
    if os.path.exists(part): os.remove(part)
    return False, last

def main():
    ap = argparse.ArgumentParser(description="Download the NF v030 depth caches (no account or key needed).")
    ap.add_argument("destination", help="folder to download into (its parent folder must exist)")
    ap.add_argument("--shots", help="comma list, e.g. nf-41,nf-56 (default: all in this file)")
    ap.add_argument("--parts", help="comma list of report,depth,raw,med,fwd (default: all in this file)")
    ap.add_argument("--list", action="store_true", help="show what this file holds and stop")
    ap.add_argument("--verify-only", action="store_true", help="check files already downloaded, download nothing")
    ap.add_argument("--retries", type=int, default=4)
    a = ap.parse_args()

    files = M["files"]
    want_shots = [s.strip() for s in a.shots.split(",")] if a.shots else None
    want_parts = [p.strip() for p in a.parts.split(",")] if a.parts else None
    if want_shots: files = [f for f in files if f["shot"] in want_shots]
    if want_parts: files = [f for f in files if f["part"] in want_parts]
    shots = shots_in(files)
    exp_ts = M["expires"]
    print("Links are valid until %s." % time.strftime("%Y-%m-%d %H:%M", time.localtime(exp_ts)))

    if a.list:
        print("%-8s %-14s %6s %6s %s" % ("shot", "frames", "depth", "files", "size"))
        for s in shots:
            fs = [f for f in files if f["shot"] == s]; e = expected(s)
            print("%-8s %-14s %6d %6d %s" % (s, ("%d-%d" % e) if e else "?", sum(1 for f in fs if f["part"] == "depth"), len(fs), human(sum(f["size"] for f in fs))))
        print("Total: %d files, %s" % (len(files), human(sum(f["size"] for f in files)))); return
    if not files: print("Nothing matches --shots/--parts. Use --list to see what is here."); return 1

    dest = os.path.abspath(a.destination)
    if not os.path.isdir(os.path.dirname(dest)):
        print("The parent folder %s does not exist (is the drive connected?). Nothing was written." % os.path.dirname(dest)); return 2
    if not a.verify_only and time.time() > exp_ts:
        print("These links have expired. Ask for a fresh copy.py."); return 3
    os.makedirs(dest, exist_ok=True)

    files.sort(key=lambda f: (f["shot"] not in PRIORITY, PRIORITY.index(f["shot"]) if f["shot"] in PRIORITY else 0, int(f["shot"].split("-")[1]), PART_ORDER.index(f["part"]), f["rel"]))
    lines, bad_total = [], 0
    for s in shots:
        fs = [f for f in files if f["shot"] == s]
        got_frames, bad = set(), []
        for f in fs:
            p = target_path(dest, f)
            if complete(p, f):
                if f["part"] == "depth" and frame_of(f) is not None: got_frames.add(frame_of(f))
                continue
            if a.verify_only: bad.append(f["rel"]); continue
            ok, why = download(f, p, a.retries)
            if ok:
                if f["part"] == "depth" and frame_of(f) is not None: got_frames.add(frame_of(f))
            else:
                bad.append("%s (%s)" % (f["rel"], why))
        e = expected(s)
        depth_in_file = {frame_of(f) for f in fs if f["part"] == "depth"}
        missing = []
        if e and any(f["part"] == "depth" for f in fs):
            missing = [n for n in range(e[0], e[1] + 1) if n not in got_frames]
        total = sum(1 for f in fs if complete(target_path(dest, f), f))
        status = "OK" if not bad and not missing else "INCOMPLETE"
        if depth_in_file:
            line = "%s: frames %s, depth EXRs received %d of %d, files %d of %d, missing frames: %s, %s" % (
                s, ("%d-%d" % e) if e else "?", len(got_frames), (e[1] - e[0] + 1) if e else len(depth_in_file), total, len(fs),
                (",".join(map(str, missing)) if missing else "none"), status)
        else:
            line = "%s: frames %s, depth not selected, files %d of %d, %s" % (s, ("%d-%d" % e) if e else "?", total, len(fs), status)
        if bad: line += "\n    not downloaded: " + "; ".join(bad[:10]) + (" ..." if len(bad) > 10 else "")
        print(line); lines.append(line); bad_total += len(bad)
    with open(os.path.join(dest, "REPORT.txt"), "w") as r:
        r.write("NF v030 depth cache download, %s\n" % time.strftime("%Y-%m-%d %H:%M")); r.write("\n".join(lines) + "\n")
    print("Report written to %s" % os.path.join(dest, "REPORT.txt"))
    return 0 if bad_total == 0 else 1

if __name__ == "__main__":
    sys.exit(main())
