#!/usr/bin/env python3
"""Build one offline HTML preview from the reviewed workbench files.

No uploads or deployments. Default output is an ignored local artifact.
Opening the file does not connect to any account or load demonstration data.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
COMPONENTS = {
    "../dashboard/static/evidence.js": "frontend/dashboard/static/evidence.js",
    "./planner.js": "frontend/workbench/planner.js",
    "./drafts.js": "frontend/workbench/drafts.js",
    "./app.js": "frontend/workbench/app.js",
}


def build(output: Path) -> dict:
    sources = ["frontend/workbench/index.html", "frontend/workbench/style.css", *COMPONENTS.values()]
    contents = {}
    for rel in sources:
        path = ROOT / rel
        if path.is_symlink() or not path.resolve().is_relative_to(ROOT / "frontend"):
            raise ValueError("Only reviewed frontend files may enter the preview")
        contents[rel] = path.read_text(encoding="utf-8")
    html = contents["frontend/workbench/index.html"]
    css = contents["frontend/workbench/style.css"].replace("</style", "<\\/style")
    html, count = re.subn(r'<link rel="stylesheet" href="\./style\.css">', lambda _: "<style>\n" + css + "\n</style>", html)
    if count != 1:
        raise ValueError("Stylesheet entry changed; update the preview builder explicitly")
    for src, rel in COMPONENTS.items():
        js = contents[rel].replace("</script", "<\\/script")
        pattern = r'<script src="' + re.escape(src) + r'"></script>'
        html, count = re.subn(pattern, lambda _: "<script>\n" + js + "\n</script>", html)
        if count != 1:
            raise ValueError("Script entry changed: " + src)
    if re.search(r'<script\b[^>]*\bsrc=', html):
        raise ValueError("Unexpected external script in portable preview")
    html = html.replace("<head>", "<head>\n<!-- Offline DANIU workbench candidate: no account connection or automatic trading. -->", 1)
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(html, encoding="utf-8")
    receipt = {
        "status": "BUILT_LOCAL_ONLY",
        "preview": str(output.relative_to(ROOT) if output.is_relative_to(ROOT) else output),
        "default_mode": "DISCONNECTED",
        "published": False,
        "sha256": hashlib.sha256(output.read_bytes()).hexdigest(),
        "bytes": output.stat().st_size,
        "components": {rel: hashlib.sha256((ROOT / rel).read_bytes()).hexdigest() for rel in sources},
    }
    output.with_suffix(".receipt.json").write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return receipt


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "artifacts/workbench-20261027/daniu-btc-workbench.html")
    args = parser.parse_args()
    print(json.dumps(build(args.output.resolve()), ensure_ascii=False))
