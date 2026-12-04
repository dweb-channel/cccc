"""Join line- and byte-addressed source claims to semantic review, exposure and actual edits."""

import argparse
from collections import Counter, defaultdict
import csv
import difflib
import gzip
import hashlib
import json
from pathlib import Path


def records(path):
    with path.open(encoding="utf-8") as stream:
        for line in stream:
            yield json.loads(line)


def keyed(path):
    result = {}
    for row in records(path):
        key = row["claim_id"]
        if key in result:
            raise ValueError(f"Repeated claim in {path.name}: {key}")
        result[key] = row
    return result


def digest(data):
    return hashlib.sha256(data).hexdigest()


def disposition(row, inventory, after, workspace):
    if row.get("metadata_only") or row["origin"] == "private_metadata_only":
        return "metadata_only", None, set()
    origin = row["origin"]
    current = (after if origin == "git_baseline" else workspace) / row["path"]
    if not current.is_file() or current.is_symlink():
        return "removed", None, set()
    if not row.get("sha256"):
        return "outside_body_audit", current.stat().st_size, set()
    data = current.read_bytes()
    if digest(data) == row["sha256"]:
        return "same", len(data), set()
    old = row.get("snapshot")
    if not old or not (inventory / old).is_file():
        return "modified", len(data), set()
    previous = (inventory / old).read_bytes()
    if digest(previous) != row["sha256"]:
        raise ValueError(f"Snapshot differs: {row['path']}")
    if not row.get("claim_domain"):
        return "modified", len(data), set()
    matcher = difflib.SequenceMatcher(
        None, previous.splitlines(), data.splitlines(), autojunk=False
    )
    changed = set()
    for opcode, left, right, _, _ in matcher.get_opcodes():
        if opcode in ("replace", "delete"):
            changed.update(range(left + 1, right + 1))
    return "modified", len(data), changed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("inventory", "review", "after", "workspace", "scorecard", "out"):
        parser.add_argument("--" + arg, type=Path, required=True)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    if any(args.out.iterdir()):
        parser.error("Output directory must be new or empty")
    files = {x["file_id"]: x for x in records(args.inventory / "files.jsonl")}
    before = {
        key: disposition(f, args.inventory, args.after, args.workspace)
        for key, f in files.items()
    }
    with (args.scorecard / "file-summary.csv").open(encoding="utf-8") as stream:
        exposure = {x["path"]: x for x in csv.DictReader(stream)}
    spans = keyed(args.inventory / "claim_spans.jsonl")
    adjudicated = keyed(args.review / "ready-to-merge.jsonl")
    manual = keyed(args.inventory / "semantic_reviews.jsonl")
    sampled = keyed(args.review / "semantic-sample.jsonl")
    evidence = keyed(args.inventory / "evidence_annotations.jsonl")
    tally = Counter()
    file_tallies = defaultdict(Counter)
    conflicts = []
    seen = set()
    with (
        (args.out / "claims.jsonl.gz").open("xb") as raw,
        gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as ledger,
    ):
        for unit in records(args.inventory / "claims.jsonl"):
            key = unit["claim_id"]
            if key in seen:
                raise ValueError(f"Duplicate source claim: {key}")
            seen.add(key)
            span, verdict = spans[key], adjudicated[key]
            if not (
                unit["raw_source_sha256"]
                == span["raw_source_sha256"]
                == verdict["raw_source_sha256"]
                and unit["source_sha256"]
                == span["source_sha256"]
                == verdict["file_sha256"]
            ):
                raise ValueError(f"Source identity does not match: {key}")
            local = manual.get(key)
            sample = sampled.get(key)
            category = verdict["independent_category_id"]
            source = "independent_review"
            why = verdict.get("evidence_status", "")
            if local:
                if local["raw_source_sha256"] != unit["raw_source_sha256"]:
                    raise ValueError(f"Local review does not match: {key}")
                if (
                    sample
                    and sample["independent_category_id"] != local["final_category_id"]
                ):
                    conflicts.append(
                        {
                            "claim_id": key,
                            "sample": sample["independent_category_id"],
                            "repo_review": local["final_category_id"],
                            "resolution": "recorded both; prefer whole-claim independent review",
                        }
                    )
                if not sample:
                    category = local["final_category_id"]
                    source = "repo_semantic_review"
                    why = local["reason"]
            if sample:
                category = sample["independent_category_id"]
                source = "blinded_stratified_sample"
                why = sample["reason"]
            if category not in (None, 1, 2, 3):
                raise ValueError(f"Unregistered category: {key}")
            eligibility = "non_claim_fragment" if category is None else "claim"
            state, _, changed = before[unit["file_id"]]
            touched = len(
                changed.intersection(range(span["line_start"], span["line_end"] + 1))
            )
            action = (
                "file_removed"
                if state == "removed"
                else "source_span_changed"
                if touched
                else "source_span_preserved"
            )
            label = f"class_{category}" if category else "non_claim_fragment"
            tally[label] += 1
            tally[action] += 1
            file_tallies[unit["file_id"]][label] += 1
            file_tallies[unit["file_id"]][action] += 1
            row = {
                "claim_id": key,
                "file_id": unit["file_id"],
                "path": unit["path"],
                "source_sha256": unit["source_sha256"],
                "lines": [span["line_start"], span["line_end"]],
                "bytes": [
                    span["original_byte_start"],
                    span["original_byte_end_exclusive"],
                ],
                "raw_bytes_sha256": span["raw_source_bytes_sha256"],
                "normalized_source_sha256": unit["raw_source_sha256"],
                "text": unit["text"],
                "kind": unit["statement_kind"],
                "eligibility": eligibility,
                "category": category,
                "decision_source": source,
                "basis": why,
                "evidence_status": verdict.get("evidence_status"),
                "direct_anchor": verdict.get("direct_anchor"),
                "guard": verdict.get("guard"),
                "consumer_ids": unit.get("consumer_evidence_ids", []),
                "code_evidence": evidence.get(key, {}).get(
                    "code_type_test_evidence", []
                ),
                "sample_refs": (sample or {}).get("evidence_refs", []),
                "review_receipt": verdict.get("label_receipt"),
                "source_action": action,
            }
            ledger.write(
                (
                    json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n"
                ).encode()
            )
    if seen != set(spans) or seen != set(adjudicated):
        raise ValueError("Claim sets do not align")
    columns = [
        "file_id",
        "path",
        "origin",
        "role",
        "before_bytes",
        "after_bytes",
        "sha256",
        "after_state",
        "claim_1",
        "claim_2",
        "claim_3",
        "non_claim_fragment",
        "source_span_changed",
        "file_removed",
        "available_trials",
        "opened_trials",
        "search_hit_trials",
        "injected_body_trials",
        "metadata_only",
        "scope",
    ]
    with (args.out / "files.csv").open("x", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=columns)
        writer.writeheader()
        for key, row in sorted(files.items(), key=lambda item: item[1]["path"]):
            observations = exposure.get(row["path"], {})
            state, size, _ = before[key]
            fc = file_tallies[key]
            writer.writerow(
                dict(
                    file_id=key,
                    path=row["path"],
                    origin=row["origin"],
                    role=row["role"],
                    before_bytes=row["bytes"],
                    after_bytes=size,
                    sha256=row.get("sha256"),
                    after_state=state,
                    claim_1=fc["class_1"],
                    claim_2=fc["class_2"],
                    claim_3=fc["class_3"],
                    non_claim_fragment=fc["non_claim_fragment"],
                    source_span_changed=fc["source_span_changed"],
                    file_removed=fc["file_removed"],
                    available_trials=observations.get("available_trials", ""),
                    opened_trials=observations.get("reads_trials", ""),
                    search_hit_trials=observations.get("search_hits_trials", ""),
                    injected_body_trials=observations.get("injected_body_trials", ""),
                    metadata_only=row.get("metadata_only", False),
                    scope="offered_as_treatment"
                    if observations
                    else "not_a_treatment_document",
                )
            )
    summary = {
        "files": len(files),
        "source_units": len(seen),
        "counts": dict(tally),
        "manual_annotations": len(manual),
        "independent_sample": len(sampled),
        "review_conflicts": conflicts,
        "semantic_source": json.loads((args.review / "ready-status.json").read_text()),
        "categories": {
            "1": "Restates code or types",
            "2": "Mechanically enforceable",
            "3": "Irreducible judgment",
        },
        "note": "A changed span records an actual byte/line edit, not proof that all semantics on the line disappeared.",
    }
    (args.out / "coverage.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2) + "\n"
    )
    print(len(files), "files;", len(seen), "source units")


if __name__ == "__main__":
    main()
