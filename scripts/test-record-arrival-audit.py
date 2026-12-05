import copy
import importlib.util
from pathlib import Path
import unittest

SPEC = importlib.util.spec_from_file_location('record_arrival_audit',
                                              Path(__file__).with_name('record-arrival-audit.py'))
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class ArrivalAuditTest(unittest.TestCase):
    def setUp(self):
        self.production = {'p50': {'basis': 1, 'baeume': []},
                           'p90': {'basis': 3, 'baeume': []},
                           'evaluation': {'final': {'original': True}}}
        self.production['manifest'] = {'modelSha256': MODULE.predictive_hash(self.production),
                                       'trainingThrough': '2026-05',
                                       'finalHoldout': ['2026-06', '2026-07']}
        self.candidate = {
            'experimentProtocol': {'deploymentEligible': False, 'selectionWasEligible': True,
                                   'finalHoldout': ['2026-08', '2026-09']},
            'manifest': {'modelSha256': 'candidate', 'trainingCodeSha256': 'code',
                         'featureCodeSha256': 'features', 'data': {'pinned': True}},
            'final': {'metrics': {'medianMae': 3.2}, 'baseline': {'medianMae': 3.3},
                      'gates': {'gates': [{'name': 'p90-coverage', 'passed': False}]},
                      'deployedComparison': {'deployed': {'medianMae': 3.1}, 'gates': []}},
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


if __name__ == '__main__':
    unittest.main()
