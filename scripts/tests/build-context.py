#!/usr/bin/env python3
"""Verify actual production context filtering without reading local secrets."""
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import uuid

root = Path(__file__).resolve().parents[2]
base = re.search(r'FROM debian:bookworm-slim@(sha256:[0-9a-f]{64}) AS runtime', (root / 'Dockerfile').read_text())[1]
image = 'ferrix-context-check-' + uuid.uuid4().hex
allowed = [
    'Cargo.toml', 'apps/api/src/main.rs',
    'apps/api/migrations/0032_service_notes.sql',
    'apps/api/templates/php-v1/index.php', 'apps/web/src/main.tsx',
    'apps/web/vendor/cn/package.json', 'docs/api-keys.md',
]
forbidden = [
    '.env', 'backup.sql', 'private.key', 'apps/web/.npmrc',
    'apps/web/e2e/fake.spec.ts', 'apps/api/tests/secret.rs',
    'apps/api/src/private.key', 'apps/web/public/.env.local',
    'apps/web/node_modules/secret.js', 'docs/private.md', '.git/config',
    'apps/api/src/debug.log', 'apps/web/public/ferrix-recovery.env',
    'apps/web/src/state.fcp', 'apps/api/src/signing.p8', 'apps/web/vendor/store.jks',
    'apps/web/public/.netrc', 'apps/api/src/nested/.git/config',
]
with tempfile.TemporaryDirectory(prefix='ferrix-context-check-') as directory:
    context = Path(directory)
    shutil.copy2(root / '.dockerignore', context / '.dockerignore')
    for file in allowed + forbidden:
        path = context / file
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('context-sentinel')
    checks = ' && '.join(
        ['test -f /ctx/' + path for path in allowed]
        + ['test ! -e /ctx/' + path for path in forbidden]
    )
    (context / 'Dockerfile').write_text(f'FROM debian:bookworm-slim@{base}\nCOPY . /ctx\nRUN {checks}\n')
    try:
        subprocess.run(['docker', 'build', '--progress=plain', '-t', image, str(context)], check=True)
    finally:
        # Remove only this unique temporary image; failed builds have no tag.
        if subprocess.run(['docker', 'image', 'inspect', image], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
            subprocess.run(['docker', 'image', 'rm', image], check=True, stdout=subprocess.DEVNULL)
print('PASS: required build inputs included; credentials, tests, logs and backup sentinels excluded')
