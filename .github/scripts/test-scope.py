"""Exercise the CI path filters with isolated commits, without modifying the checkout."""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().with_name("check-scope.sh")
ALL = {"frontend", "mobile", "android", "backend", "contract"}


class ScopeTest(unittest.TestCase):
    def test_selection(self):
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            output = repo / "outputs"

            def git(*args):
                return subprocess.check_output(
                    ["git", "-c", "user.name=CI", "-c", "user.email=ci@example.invalid",
                     "-c", "commit.gpgsign=false", *args],
                    cwd=repo, text=True,
                ).strip()

            def selected(before):
                output.write_text("")
                subprocess.run(
                    [shutil.which("bash") or "bash", str(SCRIPT)], cwd=repo, check=True,
                    env={**os.environ, "BEFORE": before, "GITHUB_OUTPUT": output.as_posix()},
                )
                flags = dict(line.split("=") for line in output.read_text().splitlines())
                self.assertEqual(set(flags), ALL)
                self.assertLessEqual(set(flags.values()), {"true", "false"})
                return {name for name, value in flags.items() if value == "true"}

            git("init", "-q")
            git("commit", "--allow-empty", "-qm", "base")
            self.assertEqual(selected(""), ALL)
            for path, expected in {
                "scripts/Build-AndroidDemo.ps1": {"android", "mobile"},
                "scripts/Use-Android.ps1": {"android", "mobile"},
                "scripts/android-paths.gradle": {"android", "mobile"},
                "mobile/plugins/withDemo.js": {"android", "mobile"},
                "mobile/tests/nested/session.test.mjs": {"mobile"},
                "mobile/tests/components.test.jsx": {"mobile"},
                "frontend/e2e/browser.mjs": ALL - {"android", "mobile"},
                "packages/flowline-core/src/tasks.ts": ALL,
                "backend/internal/contract/contract.go": ALL,
                "backend/internal/account/auth/logout.go": ALL - {"android"},
                "backend/db/migrations/00008_session_channel.go": ALL - {"android"},
                "README.md": set(),
            }.items():
                with self.subTest(path=path):
                    before = git("rev-parse", "HEAD")
                    file = repo / path
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_text("test")
                    git("add", "--", path)
                    git("commit", "-qm", "scope test")
                    self.assertEqual(selected(before), expected)


if __name__ == "__main__":
    unittest.main()
