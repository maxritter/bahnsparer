"""Record a rejected arrival refit's fresh evaluation of the retained model."""

import argparse
import copy
import hashlib
import json
from pathlib import Path


def predictive_hash(model):
    predictive = {key: value for key, value in model.items()
                  if key not in ('manifest', 'evaluation', 'audit')}
    encoded = json.dumps(predictive, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()
    return hashlib.sha256(encoded).hexdigest()


def build_audited_production(production, candidate):
    protocol, manifest = candidate['experimentProtocol'], candidate['manifest']
    if protocol['deploymentEligible']:
        raise ValueError('arrival audit expects a rejected replacement candidate')
    if not manifest['data']['pinned']:
        raise ValueError('arrival evaluation source bytes are not pinned')
    final = candidate['final']
    for gate in final['gates']['gates']:
        if gate['name'] in ('locked-runtime', 'pinned-data', 'current-sources') and not gate['passed']:
            raise ValueError(f"arrival evaluation provenance failed: {gate['name']}")
    deployed = final['deployedComparison'].get('deployed')
    if not deployed:
        raise ValueError('candidate contains no fresh evaluation of the deployed arrival model')
    before = predictive_hash(production)
    if before != production['manifest']['modelSha256']:
        raise ValueError('retained arrival model does not match its training manifest')
    failures = [gate['name'] for gate in final['gates']['gates'] if not gate['passed']]
    failures += [gate['name'] for gate in final['deployedComparison']['gates'] if not gate['passed']]
    if not protocol['selectionWasEligible']:
        failures.append('candidate-selection')
    if not failures:
        raise ValueError('rejected arrival candidate records no failed quality gate')
    audited = copy.deepcopy(production)
    audited['audit'] = {
        'schemaVersion': 1,
        'predictiveModelSha256': before,
        'evaluationHoldout': protocol['finalHoldout'],
        'evaluationData': manifest['data'],
        'evaluationCodeSha256': manifest['trainingCodeSha256'],
        'featureCodeSha256': manifest['featureCodeSha256'],
        'freshEvaluation': {'metrics': deployed, 'baseline': final['baseline']},
        'replacementStatus': 'rejected',
        'rejectedCandidate': {'modelSha256': manifest['modelSha256'],
                              'metrics': final['metrics'], 'failedGates': failures},
    }
    if predictive_hash(audited) != before:
        raise AssertionError('arrival audit changed the predictive payload')
    return audited


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--production', type=Path, required=True)
    parser.add_argument('--candidate', type=Path, required=True)
    args = parser.parse_args()
    audited = build_audited_production(json.loads(args.production.read_text()),
                                       json.loads(args.candidate.read_text()))
    args.production.write_text(json.dumps(audited, sort_keys=True, separators=(',', ':'),
                                          ensure_ascii=False) + '\n')
    print(args.production)


if __name__ == '__main__':
    main()
