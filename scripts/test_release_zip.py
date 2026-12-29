"""Run with python -I scripts/test_release_zip.py."""

import json
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest
import warnings
import zipfile


SCRIPT = Path(__file__).resolve().with_name("release-zip.py")
SNAPSHOT = SCRIPT.parents[1] / "apps/extension/manifest.permissions.json"


class ReleaseZipTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "sidesloth-1.2.3.zip"
        self.manifest = dict(json.loads(SNAPSHOT.read_text(encoding="utf-8")),
                             manifest_version=3, version="1.2.3",
                             background={"service_worker": "background.js"},
                             options_ui={"page": "options.html"},
                             side_panel={"default_path": "sidepanel.html"},
                             devtools_page="devtools.html")
        self.files = {"background.js": b"worker", "sidepanel.html": b"panel",
                      "options.html": b"options", "devtools.html": b"tools",
                      "chunks/app.js.map": b"unique payload"}

    def pack(self, *extra):
        self.files["manifest.json"] = json.dumps(self.manifest).encode()
        with zipfile.ZipFile(self.path, "w") as archive:
            for name, data in self.files.items():
                archive.writestr(name, data)
            for name in extra:
                archive.writestr(name, b"extra")

    def check(self, error=None, *args):
        result = subprocess.run([sys.executable, "-I", SCRIPT, self.path, "1.2.3", *args],
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 1 if error else 0, result.stderr)
        if error:
            self.assertIn(error, result.stderr)

    def test_name_and_integrity(self):
        self.pack()
        self.check()
        self.path.write_bytes(self.path.read_bytes().replace(b"unique payload", b"broken payload"))
        self.check("CRC")
        self.path = self.path.rename(self.path.with_name("sidesloth-1.2.3-chrome.zip"))
        self.check("filename")

    def test_entries(self):
        link = zipfile.ZipInfo("link")
        link.external_attr = stat.S_IFLNK << 16
        for name in ("../x", "a/../x", "/x", "C:/x", "a//x", link):
            with self.subTest(name=name):
                self.pack(name)
                self.check("unsafe")
        # On Windows zipfile converts backslashes to slashes when writing.
        self.pack("bad/x")
        self.path.write_bytes(self.path.read_bytes().replace(b"bad/x", b"bad\\x"))
        self.check("unsafe")
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message="Duplicate name")
            self.pack("manifest.json")
        self.check("duplicate")

    def test_manifest(self):
        for key, value in (("version", "1.2.4"), ("permissions", []), ("host_permissions", []),
                           ("optional_permissions", None), ("devtools_page", "other.html")):
            with self.subTest(key=key):
                original = self.manifest
                self.manifest = {**original, key: value}
                self.pack()
                self.check(key)
                self.manifest = original
        del self.files["sidepanel.html"]
        self.pack()
        self.check("sidepanel.html")

    def test_build(self):
        self.pack()
        build = self.path.parent / "build"
        for name, data in {**self.files, ".cache/x": b"", "chunks/.hidden": b""}.items():
            path = build / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
        self.check(None, "--build", build)
        asset = build / "chunks/app.js.map"
        asset.write_bytes(b"changed")
        self.check("content", "--build", build)
        asset.unlink()
        self.check("file list", "--build", build)


if __name__ == "__main__":
    unittest.main()
