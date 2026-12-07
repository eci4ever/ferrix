#!/usr/bin/env python3
"""Verify a Nginx image using isolated, uniquely named containers; no published ports."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import time
import uuid


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout.strip()


def verify(image):
    prefix = 'ferrix-nginx-image-' + uuid.uuid4().hex[:12]
    containers = []
    info = json.loads(run('docker', 'image', 'inspect', image))[0]
    assert info['Architecture'] == 'amd64', 'Expected the published amd64 image'
    assert info['Config']['StopSignal'] == 'SIGQUIT', 'Preserve graceful Nginx shutdown'
    with tempfile.TemporaryDirectory(prefix=prefix) as temporary:
        site = Path(temporary) / 'site'
        site.mkdir(mode=0o755)
        html = '<!doctype html><script src="/app.js"></script><h1>Ferrix site</h1>'
        javascript = 'document.documentElement.dataset.ferrix = "ready";'
        (site / 'index.html').write_text(html)
        (site / 'app.js').write_text(javascript)
        try:
            for mode in ['default', 'mounted']:
                name = prefix + '-' + mode
                command = ['docker', 'create', '--name', name, '--label', 'io.ferrix.image-test=' + prefix,
                           '--network', 'none', '--memory', '128m', '--cpus', '1', '--pids-limit', '128']
                if mode == 'mounted':
                    command += ['--mount', f'type=bind,source={site},target=/usr/share/nginx/html,readonly']
                command.append(image)
                run(*command)
                containers.append(name)
                run('docker', 'start', name)

                def fetch(path):
                    return run('docker', 'exec', name, 'wget', '-qO-', 'http://127.0.0.1' + path)

                def ready():
                    for _ in range(60):
                        try:
                            return fetch('/')
                        except subprocess.CalledProcessError:
                            time.sleep(0.25)
                    raise RuntimeError('Nginx did not become HTTP ready')

                body = ready()
                run('docker', 'exec', name, 'nginx', '-t')
                if mode == 'default':
                    assert 'Welcome to nginx!' in body
                else:
                    assert body == html
                    assert fetch('/app.js') == javascript
                    response = subprocess.run(['docker', 'exec', name, 'wget', '-S', '-O', '/dev/null',
                                               'http://127.0.0.1/app.js'], capture_output=True, text=True, check=True)
                    assert any(kind in response.stderr.lower() for kind in ['application/javascript', 'text/javascript'])
                run('docker', 'restart', '--time', '10', name)
                assert ready() == body
                run('docker', 'stop', '--time', '10', name)
                stopped = json.loads(run('docker', 'inspect', name))[0]['State']
                assert stopped['ExitCode'] == 0 and not stopped['OOMKilled']
                run('docker', 'rm', '-v', name)
                containers.remove(name)
                print(f'PASS {mode}: HTTP, restart and graceful stop', flush=True)
        finally:
            for name in containers:
                subprocess.run(['docker', 'rm', '-f', '-v', name], capture_output=True)
    print('PASS mounted HTML/JavaScript and all isolated Nginx checks', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--image', required=True)
    verify(parser.parse_args().image)
