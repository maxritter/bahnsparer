"""Which months fit, calibrate and evaluate one score-model run."""

from dataclasses import dataclass
from datetime import date, timedelta


def timetable_change(today: date) -> date:
    """The second Sunday in December on or before `today` - DB's timetable change."""
    for year in (today.year, today.year - 1):
        first = date(year, 12, 1)
        second_sunday = first + timedelta(days=(6 - first.weekday()) % 7 + 7)
        if second_sunday <= today:
            return second_sunday
    raise AssertionError("unreachable: one of the two years is always in the past")


# `monthly` reserves the whole previous timetable year (without December) for
# calibration and learns one correction per calendar month, so a trip in
# October is corrected with last October rather than with a summer.
# `monthly-older-year` reserves the year before that instead, so the previous
# year keeps training the trees; months it lacks use the pooled correction.
CALIBRATION_MODES = ("previous-summer", "recent", "monthly", "monthly-older-year")
MONTHLY_MODES = {"monthly": 1, "monthly-older-year": 2}
DEFAULT_CALIBRATION_MODE = "previous-summer"
# The recent mode holds the last two pre-holdout months of the current
# timetable year out of the coefficient fit and learns the correction there.
RECENT_CALIBRATION_MONTHS = 2


def months_through(months: list[str], through: str | None) -> list[str]:
    """Pretend the source ends at `through`, for a backtest that leaves later months untouched."""
    return [month for month in months if through is None or month <= through]


def calibration_slice(
    months: list[str],
    current_first: str,
    current_training: list[str],
    calibration_mode: str,
) -> tuple[list[str], list[str]]:
    """The calibration months and the current-year months left for the fit."""
    if calibration_mode == "recent":
        if len(current_training) <= RECENT_CALIBRATION_MONTHS:
            raise ValueError(
                f"{len(current_training)} pre-holdout months cannot also hold "
                f"{RECENT_CALIBRATION_MONTHS} calibration months"
            )
        return (
            current_training[-RECENT_CALIBRATION_MONTHS:],
            current_training[:-RECENT_CALIBRATION_MONTHS],
        )
    previous_year = int(current_first[:4]) - 1
    if calibration_mode in MONTHLY_MODES:
        year = int(current_first[:4]) - MONTHLY_MODES[calibration_mode]
        calibration = [
            month
            for month in months
            if month.startswith(f"{year}-") and not month.endswith("-12")
        ]
        if len(calibration) < 2:
            raise ValueError(f"{year} has too few months to calibrate by month")
        return calibration, current_training
    calibration = [
        month
        for month in months
        if month.startswith(f"{previous_year}-") and is_summer(month)
    ]
    return calibration, current_training


def split_months(
    months: list[str],
    current_first: str,
    holdout_count: int,
    calibration_mode: str = DEFAULT_CALIBRATION_MODE,
) -> tuple[list[list[str]], list[str], list[str]]:
    """Training windows, calibration slice, and untouched current holdout.

    Each calendar year before December is one timetable window. December is
    excluded because it contains two timetables and can assign one train number
    to two different services. By default the latest previous summer remains a
    calibration slice; older summers join the coefficient fit instead of every
    summer being discarded. In the `recent` mode the last two pre-holdout
    months of the current year are the calibration slice instead, and the
    previous summer joins its year's fit.
    """
    if calibration_mode not in CALIBRATION_MODES:
        raise ValueError(f"unknown calibration mode {calibration_mode}")
    current = [month for month in months if month >= current_first]
    if len(current) <= holdout_count + 1:
        raise ValueError(
            f"{len(current)} months is not enough to hold {holdout_count} out"
        )
    current_training, holdout = current[:-holdout_count], current[-holdout_count:]
    calibration, current_training = calibration_slice(
        months, current_first, current_training, calibration_mode
    )

    windows = [current_training]
    historical_years = sorted(
        {int(month[:4]) for month in months if month < current_first}, reverse=True
    )
    for year in historical_years:
        window = [
            month
            for month in months
            if month.startswith(f"{year}-")
            and not month.endswith("-12")
            and month not in calibration
        ]
        if window:
            windows.append(window)
    return windows, calibration, holdout


def feature_months_before(window: list[str], target: list[str]) -> list[str]:
    """Months available before a held-out slice in the same timetable year."""
    if not target:
        return []
    first = min(target)
    preceding = [month for month in window if month[:4] == first[:4] and month < first]
    if not preceding:
        raise ValueError(f"no feature months precede {target}")
    return preceding


# Months that behave like a summer. Used to carve a CALIBRATION slice out of the
# previous timetable year - one the base models never see.
SUMMER_MONTHS = ("06", "07", "08")


def is_summer(month: str) -> bool:
    return month[5:7] in SUMMER_MONTHS


@dataclass(frozen=True)
class MonthPlan:
    """Which months fit, calibrate and evaluate this run."""

    windows: list[list[str]]
    calibration: list[str]
    holdout: list[str]
    calibration_mode: str = DEFAULT_CALIBRATION_MODE

    @property
    def recent_calibration(self) -> bool:
        return self.calibration_mode == "recent"

    @property
    def monthly_calibration(self) -> bool:
        return self.calibration_mode in MONTHLY_MODES

    @property
    def training(self) -> list[str]:
        """Current-year months whose rows fit coefficients; never a calibration month."""
        return self.windows[0]

    @property
    def feature_months(self) -> list[str]:
        """Every pre-holdout month of the current year.

        The shipped feature table covers these, even when the last ones only
        calibrate.
        """
        return self.training + (self.calibration if self.recent_calibration else [])

    @property
    def calibration_feature_window(self) -> list[str]:
        """The timetable window whose earlier months give the calibration features."""
        return self.windows[0] if self.recent_calibration else self.windows[1]

    @property
    def loaded_months(self) -> list[str]:
        return sorted(
            {month for window in self.windows for month in window}
            | set(self.calibration)
            | set(self.holdout)
        )
