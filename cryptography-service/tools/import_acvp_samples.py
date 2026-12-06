"""Regenerate the offline sample fixture from a pinned NIST ACVP Server commit."""
import hashlib
import json
from pathlib import Path
from urllib.request import urlopen

COMMIT = "85f8742965b2691862079172982683757d8d91db"
ROOT = f"https://raw.githubusercontent.com/usnistgov/ACVP-Server/{COMMIT}/gen-val/json-files/"

SELECTIONS = {
    "ML-KEM-keyGen-FIPS203": {
        "keygen": ([1, 26, 51], ["d", "z", "ek", "dk"]),
    },
    "ML-KEM-encapDecap-FIPS203": {
        "encapsulate": ([1, 26, 51], ["ek", "m", "c", "k"]),
        "decapsulate": ([76, 86, 98], ["dk", "c", "k"]),
        "implicit-rejection": ([77, 88, 96], ["dk", "c", "k"]),
    },
    "ML-DSA-sigVer-FIPS204": {
        "verify": ([8, 33, 65], ["pk", "message", "context", "signature", "testPassed"]),
        "reject": ([4, 35, 71], ["pk", "message", "context", "signature", "testPassed"]),
    },
}


ADDITIONAL = {
    "keygen": [2, 27, 52],
    "encapsulate": [2, 27, 52],
    "decapsulate": [81, 87, 99],
    "implicit-rejection": [78, 90, 100],
    "verify": [7, 42, 70],
    "reject": [1, 31, 75],
}


def main():
    bundle = {"commit": COMMIT, "sources": {}, "cases": []}
    for source, selections in SELECTIONS.items():
        path = source + "/internalProjection.json"
        with urlopen(ROOT + path, timeout=30) as response:
            raw = response.read()
        vectors = json.loads(raw)
        bundle["sources"][source] = {"path": path, "revision": vectors["revision"],
            "sha256": hashlib.sha256(raw).hexdigest()}
        by_id = {test["tcId"]: (group, test) for group in vectors["testGroups"] for test in group["tests"]}
        for operation, (identifiers, fields) in selections.items():
            for identifier in [*identifiers, *ADDITIONAL[operation]]:
                group, vector = by_id[identifier]
                bundle["cases"].append({"source": source, "operation": operation, "tcId": identifier,
                    **({"extended": True} if identifier not in identifiers else {}),
                    "tgId": group["tgId"], "parameterSet": group["parameterSet"],
                    "values": {key: (vector[key] if key in vector else group[key]) for key in fields}})
    target = Path(__file__).resolve().parents[1] / "app" / "acvp_samples.json"
    target.write_text(json.dumps(bundle, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
