"""Exercise release tag promotion without contacting a registry."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('promote-image.sh')

class PromotionTests(unittest.TestCase):
    def run_promotion(self, stable='true', digest='sha256:' + 'a' * 64):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            docker = root / 'docker'
            docker.write_text('#!/usr/bin/env python3\nimport json, os, sys\nfrom pathlib import Path\nPath(os.environ["CAPTURE"]).write_text(json.dumps(sys.argv[1:]))\n')
            docker.chmod(0o700)
            capture = root / 'arguments.json'
            env = os.environ | {'PATH': directory + os.pathsep + os.environ['PATH'], 'CAPTURE': str(capture), 'IMAGE': 'ghcr.io/example/ferrix', 'DIGEST': digest, 'VERSION': '1.2.3' if stable == 'true' else '1.2.3-rc.1', 'COMMIT': 'b' * 40, 'STABLE': stable}
            result = subprocess.run(['bash', str(SCRIPT)], env=env, capture_output=True, text=True)
            return result, json.loads(capture.read_text()) if capture.exists() else None

    def test_stable_promotes_exact_digest_with_all_tags(self):
        result, args = self.run_promotion()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(args, ['buildx', 'imagetools', 'create', '--prefer-index=false', '--tag', 'ghcr.io/example/ferrix:1.2.3', '--tag', 'ghcr.io/example/ferrix:sha-' + 'b' * 40, '--tag', 'ghcr.io/example/ferrix:latest', 'ghcr.io/example/ferrix@sha256:' + 'a' * 64])

    def test_prerelease_does_not_touch_latest(self):
        result, args = self.run_promotion(stable='false')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('ghcr.io/example/ferrix:1.2.3-rc.1', args)
        self.assertFalse(any(':latest' in arg for arg in args))
        self.assertEqual(args[-1], 'ghcr.io/example/ferrix@sha256:' + 'a' * 64)

    def test_invalid_or_missing_digest_never_calls_registry(self):
        for digest in ['', 'latest', 'sha256:' + 'x' * 64]:
            with self.subTest(digest=digest):
                result, args = self.run_promotion(digest=digest)
                self.assertNotEqual(result.returncode, 0)
                self.assertIsNone(args)

    def test_unknown_stability_never_calls_registry(self):
        result, args = self.run_promotion(stable='yes')
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNone(args)

if __name__ == '__main__':
    unittest.main()
