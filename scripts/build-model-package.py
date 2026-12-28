#!/usr/bin/env python3
"""Build the versioned, platform-independent E5 model ZIP for download and offline import."""

from __future__ import annotations

import argparse
import filecmp
import hashlib
import re
from pathlib import Path
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets" / "organizer"
MODEL = (ROOT / "crates/keystave-core/src/embedding/MODEL").read_text().strip()
if not re.fullmatch(r"e5-[a-z0-9-]+-v[0-9]+", MODEL):
    raise ValueError(f"Invalid E5 release tag: {MODEL}")
PACKAGE = f"keystave-{MODEL}.zip"
# Keep the bytes accepted by existing clients stable under this package name.
SHA256 = {
    "e5-small.ort": "80e6ce79d89896889cedda47ad706c9625a3b4840ee79c6ef02c10cd94aa0ff7",
    "normalizer.bin": "0942789e0111452f1cc446f70036e26d24458c3c7858c53cc12ca4d87531279b",
    "unigram.bin": "f65cd2acb86d927f7969d1178c54e12eb71ce43957991e32e9bf0942fed9fa7d",
}
FILES = (*SHA256, "NOTICE", "LICENSE-MIT", "LICENSE-ORT", "ThirdPartyNotices.txt")


def build(output_dir: Path) -> Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / PACKAGE
    with tempfile.TemporaryDirectory(dir=output_dir) as tmp:
        archive = Path(tmp) / PACKAGE
        with zipfile.ZipFile(archive, "w", allowZip64=False) as package:
            for name in FILES:
                # ZipInfo defaults to 1980-01-01. Omit checkout times and host permissions.
                entry = zipfile.ZipInfo(name)
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                entry.compress_type = zipfile.ZIP_DEFLATED
                digest = hashlib.sha256()
                with (ASSETS / name).open("rb") as src, package.open(entry, "w") as dst:
                    while chunk := src.read(1024 * 1024):
                        digest.update(chunk)
                        dst.write(chunk)
                if not entry.file_size or (name in SHA256 and digest.hexdigest() != SHA256[name]):
                    raise ValueError(f"Unexpected content for {name} in {PACKAGE}")
                if name not in SHA256 and entry.file_size > 1024 * 1024:
                    raise ValueError(f"Notice exceeds the client import limit: {name}")
        if archive.stat().st_size > 64 * 1024 * 1024:
            raise ValueError(f"{PACKAGE} exceeds the client download limit")
        archive.replace(output)
    return output


def verify_inputs() -> None:
    for name in FILES:
        source = ASSETS / name
        if not source.stat().st_size:
            raise ValueError(f"Empty model package input: {name}")
        if name in SHA256 and hashlib.sha256(source.read_bytes()).hexdigest() != SHA256[name]:
            raise ValueError(f"Unexpected content for {name} in {PACKAGE}")


def self_test() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        first = build(Path(tmp) / "first")
        second = build(Path(tmp) / "second")
        assert filecmp.cmp(first, second, shallow=False)
        with zipfile.ZipFile(first) as package:
            assert package.namelist() == list(FILES)
            assert all(x.compress_type == zipfile.ZIP_DEFLATED for x in package.infolist())
            assert package.testzip() is None
            for name in FILES:
                assert package.getinfo(name).file_size == (ASSETS / name).stat().st_size
    print("build-model-package: self-test ok")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=ROOT / "target" / "model-package")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--self-test", action="store_true")
    mode.add_argument("--verify-inputs", action="store_true")
    args = parser.parse_args()
    if args.verify_inputs:
        verify_inputs()
    elif args.self_test:
        self_test()
    else:
        print(build(args.output_dir))
