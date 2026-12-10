# Depth cache download for Binc

`copy_template.py` is the script Binc runs. `make_manifest.mjs` builds the file that is sent: it lists what is in Wasabi (bucket `bincvfx`, `nf-v030-production/<shot>/depth_cache/...`), signs a read-only link for each file (120 days by default, older query signing, which Wasabi accepts for any expiry), and writes ONE self-contained `copy.py` with the links inside. No secret key is in it; each link carries the access key ID only.

Make a fresh one (any time more is in Wasabi, or when the links run out):

    node make_manifest.mjs --out <folder> --days 120 --reports <folder with nf-XX.json DEPTH_CACHE_REPORT copies>

(`CORE_DIST=<path to apps/runpod-dashboard/libs/core/dist>` if the app's core is built elsewhere.) Do not commit the generated `copy.py`: its links are credentials until they expire.

What Binc runs (Python 3, nothing to install; macOS, Linux, Windows):

    python3 copy.py <destination-folder>
    python3 copy.py <destination-folder> --list
    python3 copy.py <destination-folder> --shots nf-41,nf-56 --parts depth,report
    python3 copy.py <destination-folder> --verify-only

Parts: report, depth, raw, med, fwd. Files land in `<destination>/<shot>/depth_cache/...` with their original names. It refuses to run if the destination's parent folder does not exist, skips files that are already complete, downloads one at a time, checks each file's size (and MD5 where the storage has a plain one), and ends with one line per shot: expected frame range, EXRs received, missing frames, status, plus `REPORT.txt`.
