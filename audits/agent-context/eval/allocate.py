"""Create the concealed, blocked-randomized allocation before the first trial."""

import argparse
import hashlib
import json
import random
import secrets
from pathlib import Path


def allocate():
    chooser = random.SystemRandom()
    rows = []
    for replicate in range(1, 4):
        block = [
            {"task": task, "arm": arm, "replicate": replicate, "id": secrets.token_hex(8)}
            for task in ("archive", "membership")
            for arm in ("A", "B", "C")
        ]
        chooser.shuffle(block)
        rows.extend(block)
    if len({item["id"] for item in rows}) != len(rows):
        raise RuntimeError("Trial ID collision")
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sealed_path", type=Path)
    args = parser.parse_args()
    payload = (json.dumps(allocate(), separators=(",", ":"), indent=2) + "\n").encode()
    with args.sealed_path.open("xb") as output:
        output.write(payload)
    args.sealed_path.chmod(0o600)
    print(hashlib.sha256(payload).hexdigest())


if __name__ == "__main__":
    main()
