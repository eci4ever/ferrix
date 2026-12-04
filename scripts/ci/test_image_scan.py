import unittest
from check_image_scan import check


def report(*issues):
    return {'SchemaVersion': 2, 'ArtifactType': 'container_image', 'Results': [{'Vulnerabilities': list(issues)}]}


class ImageScanTests(unittest.TestCase):
    def test_fixable_high_and_critical_block(self):
        issues = [{'VulnerabilityID': 'CVE-test', 'PkgName': 'test', 'Severity': s, 'FixedVersion': '2.0'} for s in ['HIGH', 'CRITICAL']]
        blocking, unresolved = check(report(*issues))
        self.assertEqual(len(blocking), 2)
        self.assertEqual(unresolved, 0)

    def test_unfixed_findings_are_reported_without_blocking(self):
        blocking, unresolved = check(report({'Severity': 'HIGH'}, {'Severity': 'CRITICAL', 'FixedVersion': ''}, {'Severity': 'MEDIUM', 'FixedVersion': '2'}))
        self.assertEqual(blocking, [])
        self.assertEqual(unresolved, 2)

    def test_empty_package_result_is_valid(self):
        self.assertEqual(check(report()), ([], 0))
        self.assertEqual(check({'SchemaVersion': 2, 'ArtifactType': 'container_image', 'Results': [{}]}), ([], 0))

    def test_filesystem_inventory_requires_explicit_type(self):
        data = {'SchemaVersion': 2, 'ArtifactType': 'filesystem', 'Results': []}
        self.assertEqual(check(data, 'filesystem'), ([], 0))
        with self.assertRaises(ValueError):
            check(data)

    def test_missing_or_invalid_report_fails_closed(self):
        for malformed in [None, {}, [], {'SchemaVersion': 1}, {'SchemaVersion': 2, 'ArtifactType': 'filesystem', 'Results': []}, {'SchemaVersion': 2, 'ArtifactType': 'container_image', 'Results': ['bad']}, report('bad')]:
            with self.subTest(report=malformed):
                with self.assertRaises(ValueError):
                    check(malformed)


if __name__ == '__main__':
    unittest.main()
