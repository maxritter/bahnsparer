import contextlib
import copy
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    'record_arrival_audit', Path(__file__).with_name('record-arrival-audit.py'),
)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class ArrivalAuditTest(unittest.TestCase):
    def setUp(self):
        self.production = {
            'p50': {'basis': 1, 'baeume': []},
            'p90': {'basis': 3, 'baeume': []},
            'evaluation': {'final': {'original': True}},
        }
        self.production['manifest'] = {
            'modelSha256': MODULE.predictive_hash(self.production),
            'trainingThrough': '2026-05',
            'finalHoldout': ['2026-06', '2026-07'],
        }
        self.candidate = {
            'experimentProtocol': {
                'deploymentEligible': False, 'selectionWasEligible': True,
                'finalHoldout': ['2026-08', '2026-09'],
            },
            'manifest': {
                'modelSha256': 'candidate', 'trainingCodeSha256': 'code',
                'featureCodeSha256': 'features', 'data': {'pinned': True},
            },
            'final': {
                'metrics': {'medianMae': 3.2}, 'baseline': {'medianMae': 3.3},
                'gates': {'gates': [{'name': 'p90-coverage', 'passed': False}]},
                'deployedComparison': {'deployed': {'medianMae': 3.1}, 'gates': []},
            },
        }

    def test_new_audit_preserves_predictions_training_and_original_evaluation(self):
        original = copy.deepcopy(self.production)
        audited = MODULE.build_audited_production(self.production, self.candidate)
        self.assertEqual(MODULE.predictive_hash(audited), MODULE.predictive_hash(original))
        self.assertEqual(audited['manifest'], original['manifest'])
        self.assertEqual(audited['evaluation'], original['evaluation'])
        self.assertEqual(self.production, original)
        self.assertEqual(audited['audit']['evaluationHoldout'], ['2026-08', '2026-09'])
        self.assertEqual(audited['audit']['freshEvaluation']['metrics']['medianMae'], 3.1)
        self.assertEqual(audited['audit']['rejectedCandidate']['failedGates'], ['p90-coverage'])

    def test_unverified_source_or_changed_production_cannot_receive_fresh_metrics(self):
        self.candidate['manifest']['data']['pinned'] = False
        with self.assertRaisesRegex(ValueError, 'not pinned'):
            MODULE.build_audited_production(self.production, self.candidate)
        self.candidate['manifest']['data']['pinned'] = True
        self.production['p50']['basis'] = 99
        with self.assertRaisesRegex(ValueError, 'training manifest'):
            MODULE.build_audited_production(self.production, self.candidate)

    def test_promoted_candidate_or_missing_deployed_evaluation_is_rejected(self):
        self.candidate['experimentProtocol']['deploymentEligible'] = True
        with self.assertRaisesRegex(ValueError, 'rejected replacement'):
            MODULE.build_audited_production(self.production, self.candidate)
        self.candidate['experimentProtocol']['deploymentEligible'] = False
        self.candidate['final']['deployedComparison']['deployed'] = None
        with self.assertRaisesRegex(ValueError, 'no fresh evaluation'):
            MODULE.build_audited_production(self.production, self.candidate)

    def test_predictive_hash_ignores_only_manifest_evaluation_and_audit(self):
        base = MODULE.predictive_hash(self.production)
        extra = copy.deepcopy(self.production)
        extra['manifest'] = {'anything': 1}
        extra['evaluation'] = {'other': 2}
        extra['audit'] = {'schemaVersion': 1}
        self.assertEqual(MODULE.predictive_hash(extra), base)
        # Key order never matters, any predictive field does.
        reordered = dict(reversed(list(self.production.items())))
        self.assertEqual(MODULE.predictive_hash(reordered), base)
        changed = copy.deepcopy(self.production)
        changed['p90']['basis'] = 4
        self.assertNotEqual(MODULE.predictive_hash(changed), base)

    def test_failed_provenance_gates_block_the_audit(self):
        for name in ('locked-runtime', 'pinned-data', 'current-sources'):
            with self.subTest(gate=name):
                candidate = copy.deepcopy(self.candidate)
                candidate['final']['gates']['gates'].append({'name': name, 'passed': False})
                with self.assertRaisesRegex(ValueError, f'provenance failed: {name}'):
                    MODULE.build_audited_production(self.production, candidate)

    def test_quality_gate_failure_is_not_a_provenance_failure(self):
        # Only the three provenance gates abort; a failed quality gate is what
        # the audit records.
        audited = MODULE.build_audited_production(self.production, self.candidate)
        self.assertEqual(audited['audit']['replacementStatus'], 'rejected')
        self.assertEqual(audited['audit']['schemaVersion'], 1)
        self.assertEqual(
            audited['audit']['predictiveModelSha256'], self.production['manifest']['modelSha256']
        )
        self.assertEqual(audited['audit']['rejectedCandidate']['modelSha256'], 'candidate')
        self.assertEqual(audited['audit']['rejectedCandidate']['metrics'], {'medianMae': 3.2})
        self.assertEqual(audited['audit']['evaluationCodeSha256'], 'code')
        self.assertEqual(audited['audit']['featureCodeSha256'], 'features')
        self.assertEqual(audited['audit']['evaluationData'], {'pinned': True})
        self.assertEqual(
            audited['audit']['freshEvaluation'],
            {'metrics': {'medianMae': 3.1}, 'baseline': {'medianMae': 3.3}},
        )

    def test_rejection_without_any_failed_gate_is_refused(self):
        self.candidate['final']['gates']['gates'][0]['passed'] = True
        with self.assertRaisesRegex(ValueError, 'no failed quality gate'):
            MODULE.build_audited_production(self.production, self.candidate)

    def test_failures_collect_final_deployed_and_selection_reasons_in_order(self):
        self.candidate['experimentProtocol']['selectionWasEligible'] = False
        self.candidate['final']['deployedComparison']['gates'] = [
            {'name': 'deployed-p50-pinball', 'passed': False},
            {'name': 'deployed-median-mae', 'passed': True},
        ]
        self.candidate['final']['gates']['gates'].append({'name': 'segments', 'passed': True})
        audited = MODULE.build_audited_production(self.production, self.candidate)
        self.assertEqual(
            audited['audit']['rejectedCandidate']['failedGates'],
            ['p90-coverage', 'deployed-p50-pinball', 'candidate-selection'],
        )

    def test_failed_selection_alone_is_enough_to_record_a_rejection(self):
        self.candidate['final']['gates']['gates'][0]['passed'] = True
        self.candidate['experimentProtocol']['selectionWasEligible'] = False
        audited = MODULE.build_audited_production(self.production, self.candidate)
        self.assertEqual(
            audited['audit']['rejectedCandidate']['failedGates'], ['candidate-selection']
        )

    def test_a_second_audit_replaces_the_first_without_changing_predictions(self):
        first = MODULE.build_audited_production(self.production, self.candidate)
        self.candidate['experimentProtocol']['finalHoldout'] = ['2026-10', '2026-11']
        second = MODULE.build_audited_production(first, self.candidate)
        self.assertEqual(second['audit']['evaluationHoldout'], ['2026-10', '2026-11'])
        self.assertEqual(MODULE.predictive_hash(second), MODULE.predictive_hash(self.production))


class ArrivalAuditCommandTest(unittest.TestCase):
    """The command line wrapper: files in, one rewritten production file out."""

    def setUp(self):
        fixture = ArrivalAuditTest()
        fixture.setUp()
        self.production = fixture.production
        self.candidate = fixture.candidate
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name)
        self.production_path = root / 'arrival-window-model.json'
        self.candidate_path = root / 'candidate.json'
        self.production_path.write_text(json.dumps(self.production))
        self.candidate_path.write_text(json.dumps(self.candidate))

    def run_main(self, *arguments):
        output = io.StringIO()
        with patch.object(sys, 'argv', ['record-arrival-audit.py', *arguments]):
            with contextlib.redirect_stdout(output):
                MODULE.main()
        return output.getvalue()

    def test_main_rewrites_production_with_audit_in_canonical_form(self):
        printed = self.run_main(
            '--production', str(self.production_path),
            '--candidate', str(self.candidate_path),
        )
        self.assertEqual(printed, f'{self.production_path}\n')
        text = self.production_path.read_text()
        self.assertTrue(text.endswith('\n'))
        self.assertEqual(text.count('\n'), 1)
        written = json.loads(text)
        self.assertEqual(written['audit']['replacementStatus'], 'rejected')
        self.assertEqual(written['manifest'], self.production['manifest'])
        self.assertEqual(MODULE.predictive_hash(written), self.production['manifest']['modelSha256'])
        # Canonical: sorted keys and compact separators.
        self.assertEqual(
            text,
            json.dumps(written, sort_keys=True, separators=(',', ':'), ensure_ascii=False) + '\n',
        )
        # The candidate file is only read.
        self.assertEqual(json.loads(self.candidate_path.read_text()), self.candidate)

    def test_main_leaves_production_untouched_when_the_candidate_is_refused(self):
        self.candidate['experimentProtocol']['deploymentEligible'] = True
        self.candidate_path.write_text(json.dumps(self.candidate))
        before = self.production_path.read_bytes()
        with self.assertRaisesRegex(ValueError, 'rejected replacement'):
            self.run_main(
                '--production', str(self.production_path),
                '--candidate', str(self.candidate_path),
            )
        self.assertEqual(self.production_path.read_bytes(), before)

    def test_main_requires_both_paths(self):
        for arguments in (
            ('--production', str(self.production_path)),
            ('--candidate', str(self.candidate_path)),
            (),
        ):
            with self.subTest(arguments=arguments):
                with contextlib.redirect_stderr(io.StringIO()) as stderr:
                    with self.assertRaises(SystemExit) as raised:
                        self.run_main(*arguments)
                self.assertEqual(raised.exception.code, 2)
                self.assertIn('required', stderr.getvalue())

    def test_main_fails_on_a_missing_production_file(self):
        with self.assertRaises(FileNotFoundError):
            self.run_main(
                '--production', str(self.production_path.with_name('missing.json')),
                '--candidate', str(self.candidate_path),
            )


if __name__ == '__main__':
    unittest.main()
