"""Verify the WXT store ZIP without extracting it."""

import argparse
import json
from pathlib import Path
import re
import stat
import zipfile
import zlib


SNAPSHOT = Path(__file__).resolve().parents[1] / "apps/extension/manifest.permissions.json"
ENTRYPOINTS = {
    "background.service_worker": "background.js",
    "side_panel.default_path": "sidepanel.html",
    "options_ui.page": "options.html",
    "devtools_page": "devtools.html",
}


def check_manifest(manifest, version, files):
    if not isinstance(manifest, dict) or manifest.get("manifest_version") != 3:
        raise ValueError("expected a Manifest V3 extension")
    if manifest.get("version") != version:
        raise ValueError(f"expected manifest version {version}")
    snapshot = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    fields = ("permissions", "host_permissions", "optional_permissions", "optional_host_permissions")
    for field in fields:
        if (field in manifest) != (field in snapshot) or manifest.get(field) != snapshot.get(field):
            raise ValueError(f"unexpected {field}")
    for field in ("content_scripts", "web_accessible_resources"):
        if field in manifest:
            raise ValueError(f"unexpected {field}")
    for field, name in ENTRYPOINTS.items():
        value = manifest
        for key in field.split("."):
            value = value.get(key) if isinstance(value, dict) else None
        if value != name or not files.get(name):
            raise ValueError(f"expected {field} to reference a nonempty {name}")


def check_files(archive):
    files = {}
    seen = set()
    for entry in archive.infolist():
        name = entry.orig_filename  # zipfile may truncate NULs or normalize backslashes.
        parts = name.split("/")
        if (name != entry.filename or re.search(r'[\\:<>"|?*\x00-\x1f]', name)
                or any(not part or part.startswith(".") or part.endswith((".", " "))
                       or re.fullmatch(r"(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?", part, re.I)
                       for part in parts)
                or entry.external_attr & 0x10  # DOS directory flag
                or stat.S_IFMT(entry.external_attr >> 16) not in (0, stat.S_IFREG)):
            raise ValueError(f"unsafe ZIP entry: {name!r}")
        if name.casefold() in seen:
            raise ValueError(f"duplicate ZIP entry: {name!r}")
        seen.add(name.casefold())
        files[name] = entry.file_size
    for name in seen:
        if any(parent.as_posix() in seen for parent in Path(name).parents):
            raise ValueError(f"file used as directory: {name!r}")
    if "manifest.json" not in files:
        raise ValueError("missing manifest.json")
    return files


def verify(path, version, build):
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("expected X.Y.Z")
    expected = f"sidesloth-{version}.zip"
    if path.name != expected:
        raise ValueError(f"expected filename {expected}")
    with zipfile.ZipFile(path) as archive:
        files = check_files(archive)
        if build is not None:
            # WXT zipDir uses tinyglobby **/*, onlyFiles, dot off, no excludes.
            output = {p.relative_to(build).as_posix(): p for p in build.rglob("*")
                      if not any(part.startswith(".") for part in p.relative_to(build).parts)
                      and p.is_file()}
            diff = files.keys() ^ output.keys()
            if diff:
                raise ValueError(f"ZIP/build file list differs: {sorted(diff)}")
        for name in files:
            data = archive.read(name)  # Reading to EOF checks each member's CRC.
            if len(data) != files[name]:
                raise ValueError(f"unexpected ZIP entry size: {name}")
            if build is not None and data != output[name].read_bytes():
                raise ValueError(f"ZIP/build content differs: {name}")
            if name == "manifest.json":
                check_manifest(json.loads(data.decode("utf-8")), version, files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip", type=Path)
    parser.add_argument("version")
    parser.add_argument("--build", type=Path)
    args = parser.parse_args()
    try:
        verify(args.zip, args.version, args.build)
    except (OSError, ValueError, RuntimeError, EOFError, zipfile.BadZipFile, zlib.error) as error:
        parser.exit(1, f"{parser.prog}: {error}\n")
    print(f"Verified {args.zip}")
