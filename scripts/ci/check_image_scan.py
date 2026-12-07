#!/usr/bin/env python3
"""Fail release promotion on fixable HIGH/CRITICAL image vulnerabilities."""
import argparse
import json
import sys
from pathlib import Path


def check(report, artifact_type="container_image"):
    if not isinstance(report, dict) or report.get('SchemaVersion') != 2 or report.get('ArtifactType') != artifact_type or not isinstance(report.get('Results'), list):
        raise ValueError('Missing or unsupported Trivy vulnerability report')
    blocking = []
    unresolved = 0
    for result in report['Results']:
        if not isinstance(result, dict):
            raise ValueError('Invalid scan result')
        vulnerabilities = result.get('Vulnerabilities')
        if vulnerabilities is None:
            vulnerabilities = []
        if not isinstance(vulnerabilities, list):
            raise ValueError('Invalid vulnerability list')
        for issue in vulnerabilities:
            if not isinstance(issue, dict):
                raise ValueError('Invalid vulnerability record')
            if issue.get('Severity') in ('HIGH', 'CRITICAL'):
                if issue.get('FixedVersion', '').strip():
                    blocking.append((issue.get('VulnerabilityID', 'unknown'), issue.get('PkgName', 'unknown'), issue['Severity'], issue['FixedVersion']))
                else:
                    unresolved += 1
    return blocking, unresolved


def main():
    try:
        parser = argparse.ArgumentParser()
        parser.add_argument('report')
        parser.add_argument('--artifact-type', choices=['container_image', 'filesystem', 'repository'], default='container_image')
        args = parser.parse_args()
        blocking, unresolved = check(json.loads(Path(args.report).read_text()), args.artifact_type)
    except (OSError, ValueError, IndexError, TypeError, AttributeError) as error:
        print(f'Vulnerability scan gate failed: {error}', file=sys.stderr)
        return 1
    print(f'Vulnerability scan: {len(blocking)} fixable HIGH/CRITICAL findings; {unresolved} without published fixes. Full results are retained in the scan artifact.')
    for cve, package, severity, fix in blocking:
        print(f'{severity}: {cve} in {package}; fixed in {fix}')
    return int(bool(blocking))


if __name__ == '__main__':
    raise SystemExit(main())
