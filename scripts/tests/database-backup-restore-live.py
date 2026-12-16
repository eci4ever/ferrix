#!/usr/bin/env python3
"""Real HTTP/PostgreSQL/MariaDB backup roundtrips in a disposable schema and containers."""
import argparse
import os
import urllib.parse
import importlib.util
from pathlib import Path
import json
import secrets
import subprocess
import time
import uuid

spec = importlib.util.spec_from_file_location('live', Path(__file__).with_name('resource-permissions-live.py'))
live = importlib.util.module_from_spec(spec)
spec.loader.exec_module(live)
live.SCHEMA = 'database_roundtrip_' + uuid.uuid4().hex


def database_sql(container, engine, statement):
    if engine == 'postgres':
        args = ['psql', '-U', 'ferrix', '-d', 'ferrix', '-v', 'ON_ERROR_STOP=1', '-At']
    else:
        args = ['/bin/sh', '-c', 'MYSQL_PWD="$MARIADB_PASSWORD" exec mariadb --protocol=tcp --host=127.0.0.1 --user="$MARIADB_USER" "$MARIADB_DATABASE" --batch --skip-column-names']
    result = subprocess.run(['docker', 'exec', '-i', container, *args], input=statement+'\n', text=True, capture_output=True, env=live.ENV, timeout=20)
    assert result.returncode == 0, 'Disposable database SQL failed'
    return result.stdout.strip()


def scenario(origin):
    manager, student = live.Client(origin), live.Client(origin)
    password = secrets.token_urlsafe(32)
    manager.request('POST', '/auth/setup', {'name': 'Backup audit', 'email': 'audit@example.test', 'password': password})
    invite = manager.request('POST', '/auth/invitations', {'email': 'student@example.test', 'role': 'member'})
    student.request('POST', '/auth/accept-invitation', {'name': 'Student', 'email': 'student@example.test', 'password': password, 'token': invite['token']})
    project = manager.request('POST', '/projects', {'name': 'Disposable database roundtrip'}, expected=201)['id']
    environment = manager.request('GET', f'/projects/{project}/environments')['environments'][0]['id']
    def wait_deploy(service, job):
        deadline = time.monotonic()+180
        while time.monotonic()<deadline:
            current = next(j for j in manager.request('GET', f'/services/{service}/deployments') if j['id']==job['id'])
            assert current['status'] != 'failed', 'Database deployment failed'
            if current['status']=='succeeded':
                return manager.request('GET', f'/services/{service}/runtime')['container_id']
            time.sleep(.5)
        raise AssertionError('Database deployment timed out')
    def wait_job(service, job, expected='succeeded'):
        deadline = time.monotonic()+120
        while time.monotonic()<deadline:
            current = next(j for j in manager.request('GET', f'/services/{service}/backups') if j['id']==job['id'])
            if current['status'] in ['failed', 'succeeded']:
                assert current['status']==expected, 'Backup/restore terminal state did not match expected result'
                return current
            time.sleep(.5)
        raise AssertionError('Backup/restore timed out')
    for engine in ['postgres', 'mariadb']:
        config = {'kind': 'database', 'name': engine+' audit', 'engine': engine}
        if image_id := os.environ.get(f'FERRIX_TEST_{engine.upper()}_IMAGE_ID'):
            config['image_id'] = image_id
        service = manager.request('POST', f'/environments/{environment}/services', config, expected=201)['id']
        base = f'/services/{service}/backups'
        manager.request('POST', base, {}, expected=422)
        container = wait_deploy(service, manager.request('POST', f'/services/{service}/deploy', {}, expected=202))
        assert not json.loads(live.command(['docker', 'inspect', container, '--format', '{{json .HostConfig.PortBindings}}']))
        config = manager.request('GET', f'/services/{service}/configuration')
        policy = None
        if REMOTE:
            endpoint = os.environ['FERRIX_TEST_S3_ENDPOINT']
            assert os.environ.get('FERRIX_TEST_S3_DISPOSABLE') == '1'
            assert urllib.parse.urlsplit(endpoint).hostname == '127.0.0.1'
            assert os.environ['FERRIX_TEST_S3_BUCKET'].startswith('ferrix-test-')
            policy = {'enabled': False, 'cron': '0 2 * * *', 'timezone': 'UTC', 'keep_last': 10, 's3': {
                'endpoint': endpoint, 'region': 'us-east-1', 'bucket': os.environ['FERRIX_TEST_S3_BUCKET'],
                'prefix': 'http-audit', 'path_style': True, 'credentials': {
                    'access_key': os.environ['FERRIX_TEST_S3_ACCESS_KEY'], 'secret_key': os.environ['FERRIX_TEST_S3_SECRET_KEY'], 'session_token': None}}}
            manager.request('POST', f'/services/{service}/backup-policy', policy, expected=204)
            manager.request('POST', f'/services/{service}/backup-policy/test', {})
        database_sql(container, engine, "CREATE TABLE audit_data (value varchar(30)); INSERT INTO audit_data VALUES ('before');")
        assert database_sql(container, engine, 'SELECT value FROM audit_data;') == 'before'
        student.request('POST', base, {}, expected=403)
        backup = manager.request('POST', base, {}, expected=202)
        manifest = wait_job(service, backup)
        assert manifest['size_bytes']>0 and len(manifest['sha256'])==64
        if REMOTE:
            assert manifest['storage'] == 's3'
            volume = 'ferrix-backups-' + uuid.UUID(service).hex
            info = json.loads(live.command(['docker', 'volume', 'inspect', volume]))[0]
            assert info['Labels'].get('io.ferrix.application') == service and info['Labels'].get('io.ferrix.backups') == 'true'
            live.command(['docker', 'volume', 'rm', volume])
            # Restore must use the original snapshot's S3 location despite changed current settings.
            manager.request('POST', f'/services/{service}/backup-policy', policy | {'s3': None}, expected=204)
        database_sql(container, engine, "INSERT INTO audit_data VALUES ('after');")
        student.request('POST', base+f'/{backup["id"]}/restore', {'name': 'Forbidden restore'}, expected=403)
        manager.request('POST', base+f'/{backup["id"]}/restore', {'name': ''}, expected=422)
        restore = manager.request('POST', base+f'/{backup["id"]}/restore', {'name': engine+' restored'}, expected=202)
        target = restore['application_id']; assert target != service
        wait_job(service, restore)
        settings = manager.request('GET', f'/services/{target}/configuration')
        assert settings['password'] != config['password']
        restored = manager.request('GET', f'/services/{target}/runtime')
        assert restored['state']=='running'
        assert database_sql(restored['container_id'], engine, 'SELECT value FROM audit_data;')=='before'
        assert database_sql(container, engine, 'SELECT value FROM audit_data ORDER BY value;')=='after\nbefore'
        manager.request('POST', f'/services/{target}/backups/{backup["id"]}/restore', {'name': 'Wrong source'}, expected=404)
        def verify(expected):
            url = '/backup-verification/' + backup['id']
            student.request('POST', url, {}, expected=403)
            manager.request('POST', url, {}, expected=202)
            for _ in range(150):
                report = manager.request('GET', '/backup-verification?q=' + backup['id'])
                status = report['items'][0]['status']
                if status not in ('queued', 'running'):
                    break
                time.sleep(.5)
            assert status == expected, status
            print(engine, manifest['storage'], status, flush=True)
        verify('verified')
        # Corrupt metadata only inside this disposable schema: the real worker must reject integrity mismatch.
        original = manifest['sha256']
        live.sql(f"UPDATE {live.SCHEMA}.database_jobs SET sha256=repeat('0',64) WHERE id='{backup['id']}'")
        verify('mismatch')
        corrupt = manager.request('POST', base+f'/{backup["id"]}/restore', {'name': engine+' corrupt rejected'}, expected=202)
        failed = wait_job(service, corrupt, expected='failed')
        assert 'checksum' in failed['message'].lower() or 'integrity' in failed['message'].lower(), failed['message']
        assert database_sql(container, engine, 'SELECT value FROM audit_data ORDER BY value;')=='after\nbefore'
        assert database_sql(restored['container_id'], engine, 'SELECT value FROM audit_data;')=='before'
        live.sql(f"UPDATE {live.SCHEMA}.database_jobs SET sha256='{original}' WHERE id='{backup['id']}'")
        if REMOTE:
            manager.request('POST', f'/services/{service}/backup-policy', policy | {'keep_last': 1, 's3': None}, expected=204)
            replacement = manager.request('POST', base, {}, expected=202)
            wait_job(service, replacement)
            deadline = time.monotonic()+60
            while True:
                original_job = next(j for j in manager.request('GET', base) if j['id']==backup['id'])
                if original_job['pruned_at']:
                    break
                assert time.monotonic()<deadline, 'Remote retention did not prune original backup'
                time.sleep(.5)
            manager.request('POST', base+f'/{backup["id"]}/restore', {'name': 'Pruned restore forbidden'}, expected=404)
            print(f'PASS: {engine} HTTP S3 upload; local backup volume removed; original remote destination downloaded/restored after policy changed; checksum rejection; remote retention and pruned-restore rejection.', flush=True)
        print(f'PASS: {engine} private Docker database; backup manifest; restored snapshot into separate running service with new password; source unchanged; student/cross-service restore denied; corrupt backup rejected without altering valid source/restore.', flush=True)


REMOTE = False
live.scenario = scenario
if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--s3', action='store_true', help='Use only the disposable local S3 runner environment.')
    REMOTE = parser.parse_args().s3
    live.main()
