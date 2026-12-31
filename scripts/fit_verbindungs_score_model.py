"""Histogram-gradient sub-models: fit, serialize for the app, evaluate the payload.

`fit-verbindungs-score.py` re-exports every name here.
"""

import math

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier


# More planned buffer may never LOWER the probability that a change holds -
# the one inversion a traveller can see and rightly distrust. Only the three
# buffer features carry the constraint (plannedGap, slackAgainstFeederP90,
# logSlack); constraining the aggregate features as well was measured on the
# frozen 2025 validation and cost 0.0009 Brier for no calibration gain.
# Measured 2026-08-19, the buffer-only constraint costs nothing at all.
TRANSFER_MONOTONE = (0, 0, 0, 0, 0, 1, 1, 1, 0, 0)

# 200 trees with up to 31 leaves, selected on the frozen July-August 2025
# validation: against the shipped 100x15 it removed a further 0.0005 Brier and
# took the worst transfer band from 1.94 to 1.79 points, while 400 trees and
# 63-leaf variants bought nothing more at twice the size. The JSON artifact
# grows to ~360 KB - still a lazy chunk, and the app evaluates a connection in
# well under a millisecond on old hardware (tmp bench, 2026-08-19).
# The learning rate is sklearn's default, written out so the selection is explicit.
TREE_LEARNING_RATE = 0.1
TREE_MAX_ITER = 200
TREE_MAX_LEAF_NODES = 31
TREE_L2_REGULARIZATION = 1
TREE_RANDOM_STATE = 17


def fit_tree(
    matrix: np.ndarray,
    labels: np.ndarray,
    monotone: tuple[int, ...] | None = None,
) -> HistGradientBoostingClassifier:
    """The compact non-linear candidate selected on July-August 2025."""
    model = HistGradientBoostingClassifier(
        learning_rate=TREE_LEARNING_RATE,
        max_iter=TREE_MAX_ITER,
        max_leaf_nodes=TREE_MAX_LEAF_NODES,
        l2_regularization=TREE_L2_REGULARIZATION,
        random_state=TREE_RANDOM_STATE,
        monotonic_cst=list(monotone) if monotone else None,
    )
    model.fit(matrix, labels)
    return model


def serialize_hist(model: HistGradientBoostingClassifier) -> dict[str, object]:
    """Turn sklearn's numeric trees into the tiny recursive form the app evaluates."""
    predictors = model._predictors
    if any(len(iteration) != 1 for iteration in predictors):
        raise ValueError("only binary histogram-gradient models can be shipped")
    return {
        "basis": float(model._baseline_prediction[0, 0]),
        "baeume": [serialize_hist_tree(iteration[0]) for iteration in predictors],
    }


def serialize_hist_tree(predictor: object, *, include_missing: bool = False) -> object:
    """One fitted histogram tree as nested [feature, threshold, left, right] lists.

    Shared by every histogram-gradient model this pipeline ships, classifier
    or regressor: the node layout is the same, only the link function differs.
    When `include_missing=True`, splits whose missing-value branch goes left
    append a 5th element `1`; otherwise 4-tuples are emitted so existing v1
    artifacts remain byte-identical.
    """
    nodes = predictor.nodes

    def node(index: int) -> object:
        current = nodes[index]
        if bool(current["is_leaf"]):
            return float(current["value"])
        if bool(current["is_categorical"]):
            raise ValueError("categorical histogram splits are not supported")
        threshold = float(current["num_threshold"])
        if math.isnan(threshold):
            raise ValueError("NaN histogram split threshold is not supported")
        if math.isinf(threshold):
            threshold = 1e308 if threshold > 0 else -1e308
        entry: list[object] = [
            int(current["feature_idx"]),
            threshold,
            node(int(current["left"])),
            node(int(current["right"])),
        ]
        if include_missing and bool(current["missing_go_to_left"]):
            entry.append(1)
        return entry

    return node(0)


def predict_serialized(serialized: dict[str, object], matrix: np.ndarray) -> np.ndarray:
    """Reference evaluator used to prove the app payload preserves sklearn output."""
    values_matrix = np.asarray(matrix, dtype=float)
    raw = np.full(len(values_matrix), float(serialized["basis"]))

    def values(root: object) -> np.ndarray:
        features: list[int] = []
        thresholds: list[float] = []
        left_indexes: list[int] = []
        right_indexes: list[int] = []
        missing_left_flags: list[bool] = []
        leaf_values: list[float] = []

        def flatten(node: object) -> int:
            index = len(features)
            features.append(-1)
            thresholds.append(0.0)
            left_indexes.append(-1)
            right_indexes.append(-1)
            missing_left_flags.append(False)
            leaf_values.append(0.0)
            if isinstance(node, list):
                if len(node) == 4:
                    feature, threshold, left, right = node
                    missing_left = False
                elif len(node) == 5:
                    feature, threshold, left, right, missing_flag = node
                    missing_left = int(missing_flag) == 1
                else:
                    raise ValueError(f"unsupported tree node length: {len(node)}")
                features[index] = int(feature)
                thresholds[index] = float(threshold)
                left_indexes[index] = flatten(left)
                right_indexes[index] = flatten(right)
                missing_left_flags[index] = missing_left
            else:
                leaf_values[index] = float(node)
            return index

        flatten(root)
        feature_array = np.asarray(features, dtype=int)
        threshold_array = np.asarray(thresholds, dtype=float)
        left_array = np.asarray(left_indexes, dtype=int)
        right_array = np.asarray(right_indexes, dtype=int)
        missing_left_array = np.asarray(missing_left_flags, dtype=bool)
        leaf_array = np.asarray(leaf_values, dtype=float)
        positions = np.zeros(len(values_matrix), dtype=int)
        while True:
            row_features = feature_array[positions]
            active_rows = np.flatnonzero(row_features >= 0)
            if not len(active_rows):
                break
            nodes = positions[active_rows]
            vals = values_matrix[active_rows, row_features[active_rows]]
            goes_left = np.where(
                np.isnan(vals),
                missing_left_array[nodes],
                vals <= threshold_array[nodes],
            )
            positions[active_rows] = np.where(
                goes_left, left_array[nodes], right_array[nodes]
            )
        return leaf_array[positions]

    for tree in serialized["baeume"]:
        raw += values(tree)
    return 1.0 / (1.0 + np.exp(-raw))
