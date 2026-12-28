"""Build one-day-ahead features from a crop's daily modal prices."""

import pandas as pd


def daily_prices(records):
    """Average modal prices per day, before any filling of missing dates."""
    frame = pd.DataFrame(records, columns=["date", "modal_price"])
    # Normalize ISO strings and MongoDB datetimes before sorting or grouping.
    dates = pd.to_datetime(frame["date"].astype(str).str[:10], format="%Y-%m-%d", errors="coerce")
    prices = pd.to_numeric(frame["modal_price"], errors="coerce")
    return prices.where(prices.gt(0) & prices.lt(float("inf"))).groupby(dates).mean().dropna()


def build_features(prices, through):
    """Use only past prices, carrying the last observation forward for up to two days."""
    calendar = pd.date_range(prices.index.min(), through)
    observed = prices.reindex(calendar)
    previous = observed.ffill(limit=2).shift(1)
    features = pd.DataFrame({
        "lag_1": previous,
        "lag_7": previous.shift(6),
        "lag_14": previous.shift(13),
        "lag_30": previous.shift(29),
        "mean_7": previous.rolling(7).mean(),
        "mean_14": previous.rolling(14).mean(),
        "mean_30": previous.rolling(30).mean(),
    })
    # A forecast needs seven covered calendar days, including five actual observations.
    enough_observations = observed.notna().shift(1, fill_value=False).rolling(7).sum().ge(5)
    return features.loc[enough_observations & features["mean_7"].notna()]
