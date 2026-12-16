#!/usr/bin/env python3
"""Deploy all four defaults through the real Ferrix scanner in a disposable workspace."""
import importlib.util
import re
import secrets
import time
import uuid
from pathlib import Path

spec = importlib.util.spec_from_file_location('live', Path(__file__).with_name('resource-permissions-live.py'))
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)


def deploy(client, environment, engine):
    service = client.request('POST', f'/environments/{environment}/services',
                             {'kind': 'database', 'engine': engine, 'name': engine}, expected=201)
    base = f"/services/{service['id']}"
    config = client.request('GET', base + '/configuration')
    reference = config['registry_image']
    assert config['image_id'] is None
    assert re.fullmatch(r'ghcr\.io/eci4ever/ferrix-database-' + engine + r'@sha256:[a-f0-9]{64}', reference)
    deployment = client.request('POST', base + '/deploy', {}, expected=202)
    deadline = time.monotonic() + 600
    while time.monotonic() < deadline:
        history = client.request('GET', base + '/deployments')
        job = next(row for row in history if row['id'] == deployment['id'])
        if job['status'] in ('succeeded', 'failed'):
            break
        time.sleep(1)
    else:
        raise TimeoutError(engine + ' deployment timed out')
    scan = job.get('scan_summary') or {}
    print(engine, reference, job['status'], job['scan_status'], scan.get('counts'), flush=True)
    assert job['status'] == 'succeeded' and job['scan_status'] == 'passed'
    assert scan['blocking_count'] == scan['exception_count'] == 0
    assert scan['scan_policy'] == 'recommended' and scan['override_of'] is None
    runtime = client.request('GET', base + '/runtime')
    assert runtime['state'] == 'running'
    actual = live.command(['docker', 'inspect', '--format', '{{.Image}}', runtime['container_id']])
    selected = live.command(['docker', 'image', 'inspect', '--format', '{{.Id}}', reference])
    assert actual == selected == job['image_id'] == scan['image_id']


def scenario(origin):
    client = live.Client(origin)
    client.request('POST', '/auth/setup', {'name': 'Database QA', 'email': 'defaults@example.test',
                                          'password': secrets.token_urlsafe(32)})
    project = client.request('POST', '/projects', {'name': 'Default images'}, expected=201)
    environment = client.request('GET', f"/projects/{project['id']}/environments")['environments'][0]
    for engine in ['postgres', 'mariadb', 'mongodb', 'redis']:
        deploy(client, environment['id'], engine)


if __name__ == '__main__':
    live.SCHEMA = 'database_defaults_' + uuid.uuid4().hex
    live.scenario = scenario
    live.main()
