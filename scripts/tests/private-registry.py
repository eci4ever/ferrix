#!/usr/bin/env python3
"""Test real authenticated pulls with a disposable TLS registry and mac3's own database.

Requires Docker, openssl, htpasswd, Cargo and the clone's development .env.
The loopback fixture uses a self-signed certificate; no Docker trust or insecure
registry configuration is changed. All credentials and Docker CLI auth are temporary.
"""
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request
import ssl
import uuid

root = Path(__file__).resolve().parents[2]
profile = {}
for line in (root / '.env').read_text().splitlines():
    if line.strip() and not line.lstrip().startswith('#') and '=' in line:
        key, value = line.split('=', 1)
        profile[key.strip()] = value.strip().strip('"').strip("'")
url = urllib.parse.urlsplit(profile['DATABASE_URL'])
assert url.hostname in ('127.0.0.1', 'localhost') and url.port == int(profile['POSTGRES_PORT']) and url.path == '/' + profile['POSTGRES_DB'], "Use this clone's local database only"
env = os.environ | {'FERRIX_TEST_DATABASE_URL': profile['DATABASE_URL']}
name = 'ferrix-registry-test-' + uuid.uuid4().hex[:12]
container = None
image = None

def run(args, **kwargs):
    return subprocess.run(args, env=env, cwd=root, check=True, **kwargs)

with tempfile.TemporaryDirectory(prefix=name) as directory:
    path = Path(directory)
    password = secrets.token_hex(24)
    env['DOCKER_CONFIG'] = str(path / 'docker-config')
    auth = subprocess.check_output(['htpasswd', '-niB', 'ferrix-test'], input=password + '\n', text=True)
    (path / 'htpasswd').write_text(auth)
    (path / 'htpasswd').chmod(0o600)
    run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', str(path / 'key.pem'), '-out', str(path / 'cert.pem'), '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        run(['docker', 'pull', 'registry:3@sha256:29172d09b5bc18e830ee72cb587f969766f6305b479daacab52575e1bbc27469'], stdout=subprocess.DEVNULL)
        # Docker chooses a free loopback port atomically.
        container = name
        subprocess.check_output(['docker', 'run', '-d', '--name', name, '--label', 'io.ferrix.test=' + name, '-p', '127.0.0.1::5000', '--mount', f'type=bind,source={path},target=/fixture,readonly', '-e', 'REGISTRY_AUTH=htpasswd', '-e', 'REGISTRY_AUTH_HTPASSWD_REALM=Ferrix test', '-e', 'REGISTRY_AUTH_HTPASSWD_PATH=/fixture/htpasswd', '-e', 'REGISTRY_HTTP_TLS_CERTIFICATE=/fixture/cert.pem', '-e', 'REGISTRY_HTTP_TLS_KEY=/fixture/key.pem', 'registry:3@sha256:29172d09b5bc18e830ee72cb587f969766f6305b479daacab52575e1bbc27469'], env=env, text=True)
        port = json.loads(subprocess.check_output(['docker', 'inspect', container], env=env, text=True))[0]['NetworkSettings']['Ports']['5000/tcp'][0]['HostPort']
        host = 'localhost:' + port
        # Self-signed loopback certificate is confined to this probe and fixture.
        context = ssl._create_unverified_context()
        for attempt in range(60):
            try:
                urllib.request.urlopen('https://' + host + '/v2/', context=context, timeout=1)
            except urllib.error.HTTPError as error:
                if error.code == 401:
                    break
                raise
            except OSError:
                if attempt == 59:
                    raise
                time.sleep(.25)
            else:
                raise AssertionError('Registry accepted anonymous access')
        run(['docker', 'login', host, '--username', 'ferrix-test', '--password-stdin'], input=password + '\n', text=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        run(['docker', 'pull', 'alpine:3.22'], stdout=subprocess.DEVNULL)
        image = host + '/ferrix-private-test:fixture'
        run(['docker', 'tag', 'alpine:3.22', image])
        run(['docker', 'push', image], stdout=subprocess.DEVNULL)
        run(['docker', 'image', 'rm', image], stdout=subprocess.DEVNULL)
        env['FERRIX_TEST_REGISTRY_HOST'] = host
        env['FERRIX_TEST_REGISTRY_PASSWORD'] = password
        run(['cargo', 'test', '-p', 'ferrix-api', 'private_registry_real_authenticated_pull', '--', '--include-ignored'])
    finally:
        if container:
            subprocess.run(['docker', 'rm', '-fv', container], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if image:
            subprocess.run(['docker', 'image', 'rm', image], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
print('Authenticated TLS registry pull passed; disposable registry, volume, tag and credentials removed.')
