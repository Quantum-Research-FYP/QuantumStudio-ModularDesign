"""Static installation descriptors. Only the isolated worker loads a managed factory."""
import hashlib
import json
import platform
import re
from importlib.metadata import version
from pathlib import Path

EXAMPLE_ID = "research-sdk-ed25519@1.0.0"
EXAMPLE_SOURCE = Path(__file__).with_name("sdk_example.py")


def example_artifact():
    return {"files": [{"path": "adapter.py", "content": EXAMPLE_SOURCE.read_bytes().decode("utf-8")}]}


def digest(artifact):
    framed = b"".join(f"{item['path']}\0{item['content']}\0".encode("utf-8")
                      for item in sorted(artifact["files"], key=lambda file: file["path"]))
    return "sha256:" + hashlib.sha256(framed).hexdigest()


def example_manifest():
    return {
        "schemaVersion": 1, "algorithmId": "ed25519", "algorithmName": "Ed25519",
        "implementationId": "research-sdk-ed25519", "version": "1.0.0",
        "name": "Research SDK Ed25519 demonstration", "category": "signature",
        "family": "Edwards-curve digital signatures", "parameterSet": "Ed25519",
        "author": "Quantum Studio", "description": "Reviewed Python adapter using the established PyCA Ed25519 implementation.",
        "license": "MIT", "language": "Python", "contractVersion": 1, "operations": ["keygen", "sign", "verify"],
        "sourceReference": "urn:quantum-studio:research-sdk:ed25519-example", "sourceRevision": "sdk-example-v1.0.0",
        "artifactDigest": digest(example_artifact()), "dependencies": [{"name": "cryptography", "version": "50.0.2"}],
        "build": "Pinned PyCA wheel, Python SDK adapter", "targetOS": ["darwin", "linux"],
        "targetArch": ["arm64", "x86_64"], "resources": {"memoryMiB": 128, "timeoutSeconds": 120},
        "classification": "standardized", "securityClaims": "Ed25519 per RFC 8032. This sample makes no new security claim.",
        "references": ["https://www.rfc-editor.org/rfc/rfc8032"],
    }


def example_descriptor():
    manifest = example_manifest()
    machine = {"aarch64": "arm64", "amd64": "x86_64"}.get(platform.machine().lower(), platform.machine().lower())
    os_name = platform.system().lower()
    available = os_name in manifest["targetOS"] and machine in manifest["targetArch"] and version("cryptography") == "50.0.2"
    return {
        **{key: manifest[key] for key in ("algorithmId", "name", "category", "family", "parameterSet",
            "language", "operations", "sourceReference", "sourceRevision", "contractVersion")},
        "id": EXAMPLE_ID, "managed": True, "custom": True, "available": available,
        "standardization": "RFC 8032", "securityClaim": manifest["securityClaims"], "library": "cryptography",
        "libraryVersion": version("cryptography"), "optimization": manifest["build"],
        "artifactSizes": {"publicKey": 32, "privateKey": 32, "signature": 64},
        "manifest": manifest, "workerTarget": {"os": os_name, "architecture": machine},
    }


# Static reviewed descriptor and factory table. Request strings never form an import path.
DESCRIPTORS = {EXAMPLE_ID: example_descriptor}


def managed_factory(identifier):
    if identifier == EXAMPLE_ID:
        from .sdk_example import ResearchEd25519
        return ResearchEd25519()
    raise ValueError("No installed factory")


def authorize(config, grants):
    expected = {identifier for identifier in config.implementationIds if identifier in DESCRIPTORS}
    if expected != set(grants):
        raise ValueError("Managed adapter approval required")
    for identifier in expected:
        descriptor = DESCRIPTORS[identifier]()
        if not descriptor["available"] or grants[identifier] != descriptor["manifest"]["artifactDigest"]:
            raise ValueError("Managed adapter artifact unavailable")


if __name__ == "__main__":
    import sys
    def checked_package(path):
        if Path(path).stat().st_size > 256 * 1024:
            raise ValueError("Package JSON exceeds 256 KiB")
        artifact = json.loads(Path(path).read_text(encoding="utf-8"))
        files = artifact.get("files") if isinstance(artifact, dict) else None
        if not isinstance(files, list) or not 1 <= len(files) <= 8 or set(artifact) != {"files"}:
            raise ValueError("Provide one to eight flat UTF-8 source files")
        seen, size = set(), 0
        for item in files:
            if not isinstance(item, dict) or set(item) != {"path", "content"}:
                raise ValueError("Each file must contain path and content")
            name, source = item["path"], item["content"]
            if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]*\.(py|c|cpp|h|hpp|md|txt|json)", name) or len(name) > 80 or name.lower() in seen:
                raise ValueError("Invalid or duplicate flat source filename")
            if not isinstance(source, str) or not source or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", source):
                raise ValueError("Source must be bounded UTF-8 text")
            seen.add(name.lower())
            size += len(name) + len(source.encode("utf-8")) + 2
        if size > 128 * 1024:
            raise ValueError("Package exceeds 128 KiB")
        return artifact

    if len(sys.argv) != 3:
        raise SystemExit("Usage: python -m app.algorithms.sdk [MANIFEST.json | --digest] SOURCE.json")
    try:
        artifact = checked_package(sys.argv[2])
        fingerprint = digest(artifact)
        if sys.argv[1] == "--digest":
            print(fingerprint)
        else:
            manifest_path = Path(sys.argv[1])
            if manifest_path.stat().st_size > 16 * 1024:
                raise ValueError("Manifest exceeds 16 KiB")
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            if not isinstance(manifest, dict) or manifest.keys() != example_manifest().keys() or manifest.get("artifactDigest") != fingerprint:
                raise ValueError("Manifest fields or package digest do not match")
            print("Package structure, manifest fields and digest match. The gateway performs strict field validation.")
    except (OSError, ValueError) as error:
        raise SystemExit(str(error))
