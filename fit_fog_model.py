#!/usr/bin/env python3
"""Fit the Konstanz fog / high-fog post-processing model used by the Fog panel.

Writes js/fogModel.js (window.FogModel): plain coefficients that js/fogPanel.js
applies in the browser to live Open-Meteo forecasts. No backend involved.

What is fitted, per lead (0 = today, 1 = tomorrow, 2 = day after):
  * logistic regression  -> P(sunshine >= 1 h) and P(sunshine >= 3 h)
  * linear quantile regression (10/50/90 %) -> hours of sunshine
  * linear quantile regression (10/50/90 %) -> brightness
    (daily global radiation as a share of a clear-sky day)
  * logistic regression -> P(at least 20 min of sunshine within one UTC hour),
    from the two daily probabilities and the time of day (no hourly model input)

Inputs: daily sunshine hours and brightness from ICON-D2, ICON-EU, ECMWF IFS
and ARPEGE (Open-Meteo previous-runs archive, lead-specific), plus what the
DWD station Konstanz (02712) measured the day before.
P(sunshine >= 1 h) has a second coefficient set ("1dp") with one more input: the
sea-level pressure difference Payerne minus Strasbourg (ICON-EU, mean of 06-15 UTC,
hPa). That is the predictor of Courvoisier's fog-top rule: negative means Bise
(fog lifted and held under the inversion), strongly positive means south-westerly
flow (mixed air, broken cloud). It lowers the cross-validated Brier score of
P(>= 1 h) by about 15 %; it does not help P(>= 3 h) and is not used there.
The browser sets the median of the hours of sunshine by P(>= 1 h): 0 h when that
chance is below 50 %, at least 1 h otherwise (sunMedianFollowsP1). A linear
quantile regression cannot put the median on the 0 h of a grey day; the rule
lowers its cross-validated error by 0.13-0.20 h. sunQ.cvMAE includes the rule,
sunQ.cvMAEnoRule is the plain regression.
Target: DWD station Konstanz, winter days (Nov-Feb).

All weights are constrained to be >= 0: the models are strongly correlated, and an
unconstrained fit gives some of them negative weights ("sunnier ARPEGE means a
darker day"), which is noise, not signal.

Usage:  pip install numpy pandas scipy requests
        python fit_fog_model.py            # downloads data, fits, writes js/fogModel.js
"""
import io, json, math, time, zipfile, datetime as dt
import numpy as np, pandas as pd, requests
from scipy.optimize import linprog, minimize

LAT, LON = 47.668, 9.178          # ICON-D2 grid point next to the DWD station
STATION = "02712"                 # DWD Konstanz
MODELS = ["icon_d2", "icon_eu", "ecmwf_ifs025", "meteofrance_arpege_europe"]
MODELS_BY_LEAD = {0: MODELS, 1: MODELS, 2: MODELS[1:]}   # ICON-D2 only reaches 48 h
WINTER = [11, 12, 1, 2]
PERIODS = [("2024-01-15", "2024-03-01"), ("2024-10-25", "2025-03-01"), ("2025-10-25", "2026-03-01"), ("2026-10-25", None)]
PAYERNE, STRASBOURG = (46.811, 6.943), (48.549, 7.640)   # SMN Payerne, Strasbourg-Entzheim
DP_MODEL, DP_HOURS = "icon_eu", (6, 15)                  # daytime mean, UTC, both ends included
CDC = "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate"


# ---- clear-sky reference: same formulas as js/fogPanel.js (keep in sync) ----
def clear_sky_day(date):
    """Clear-sky global radiation of one UTC day in Wh/m2 (Haurwitz), unscaled."""
    n = date.timetuple().tm_yday
    g = 2 * math.pi * (n - 1) / 365.0
    decl = (0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g) - 0.006758 * math.cos(2 * g)
            + 0.000907 * math.sin(2 * g) - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g))
    eot = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g)
                    - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))   # minutes
    lat = math.radians(LAT)
    total = 0.0
    for m in range(5, 1440, 10):                       # 10-minute steps, mid-points
        solar_min = m + eot + 4 * LON
        ha = math.radians(solar_min / 4.0 - 180.0)
        cz = math.sin(lat) * math.sin(decl) + math.cos(lat) * math.cos(decl) * math.cos(ha)
        if cz > 0.01:
            total += 1098.0 * cz * math.exp(-0.057 / cz) / 6.0
    return total


def sun_geometry(day, hour_end, lat=LAT, lon=LON):
    """(sine of solar elevation, hours from solar noon) at the middle of the UTC hour
    ending at hour_end. Same formulas as sunGeometry() in js/fogPanel.js (keep in sync)."""
    n = day.timetuple().tm_yday
    g = 2 * math.pi * (n - 1) / 365.0
    decl = (0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g) - 0.006758 * math.cos(2 * g)
            + 0.000907 * math.sin(2 * g) - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g))
    eot = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g)
                    - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))
    solar_min = hour_end * 60 - 30 + eot + 4 * lon
    ha = math.radians(solar_min / 4.0 - 180.0)
    la = math.radians(lat)
    return (math.sin(la) * math.sin(decl) + math.cos(la) * math.cos(decl) * math.cos(ha), (solar_min - 720) / 60.0)


HOUR_MIN_SUN = 20 / 60.0                      # an hour counts as sunny with >= 20 min of sunshine
HOUR_MIN_ELEV = math.sin(math.radians(5))     # only hours with the sun more than 5 deg up


def dwd_zip(url):
    z = zipfile.ZipFile(io.BytesIO(requests.get(url, timeout=300).content))
    name = [n for n in z.namelist() if n.startswith("produkt")][0]
    d = pd.read_csv(z.open(name), sep=";", na_values=-999)
    d.columns = [c.strip() for c in d.columns]
    return d


def dwd_listing(path, pattern):
    import re
    html = requests.get(f"{CDC}/{path}/", timeout=60).text
    return sorted(set(re.findall(pattern, html)))


def observations():
    """Daily sunshine hours and global radiation (Wh/m2) at DWD Konstanz, plus hourly
    sunshine hours (UTC hour ending at the label)."""
    parts = []
    for sub in ("historical", "recent", "now"):
        files = dwd_listing(f"10_minutes/solar/{sub}", rf"10minutenwerte_SOLAR_{STATION}_[0-9a-z_]*\.zip")
        for f in files[-1:]:
            parts.append(dwd_zip(f"{CDC}/10_minutes/solar/{sub}/{f}")[["MESS_DATUM", "GS_10", "SD_10"]])
    o = pd.concat(parts)
    o["t"] = pd.to_datetime(o.MESS_DATUM.astype(str), format="%Y%m%d%H%M")
    o = o.drop_duplicates("t").set_index("t").sort_index()["2024-01-01":]
    g = o.GS_10.resample("D").agg(["sum", "count"])
    s = o.SD_10.resample("D").agg(["sum", "count"])
    rad = (g["sum"] * 2.7778).where(g["count"] >= 138)      # J/cm2 per 10 min -> Wh/m2 per day
    sun = s["sum"].where(s["count"] >= 138)                 # hours
    hh = o.SD_10.resample("h", closed="right", label="right").agg(["sum", "count"])
    return sun, rad, hh["sum"].where(hh["count"] == 6)


def forecasts():
    """Daily model sunshine hours / radiation per lead from the previous-runs archive."""
    hv = ",".join(v + s for v in ("sunshine_duration", "shortwave_radiation") for s in ("", "_previous_day1", "_previous_day2"))
    frames = []
    for a, b in PERIODS:
        b = b or dt.date.today().isoformat()
        for k in range(4):
            try:
                r = requests.get("https://previous-runs-api.open-meteo.com/v1/forecast", timeout=120, params=dict(
                    latitude=LAT, longitude=LON, hourly=hv, models=",".join(MODELS), start_date=a, end_date=b, timezone="UTC"))
                if r.status_code == 200:
                    break
            except requests.RequestException:
                pass
            time.sleep(3)
        else:
            raise RuntimeError(f"previous-runs request failed for {a}..{b}")
        d = pd.DataFrame(r.json()["hourly"])
        d["time"] = pd.to_datetime(d.time)
        frames.append(d.set_index("time"))
    h = pd.concat(frames)
    out = {}
    for m in MODELS:
        for lead, suf in enumerate(("", "_previous_day1", "_previous_day2")):
            sun = h.get(f"sunshine_duration{suf}_{m}")
            rad = h.get(f"shortwave_radiation{suf}_{m}")
            if sun is None or sun.notna().sum() < 24 * 60:
                continue
            out[f"{m}_sun_{lead}"] = (sun / 3600).resample("D").sum(min_count=20)
            out[f"{m}_rad_{lead}"] = rad.resample("D").sum(min_count=20)
    return pd.DataFrame(out)


def pressure_gradient():
    """Daily mean (06-15 UTC) sea-level pressure difference Payerne - Strasbourg in hPa,
    per lead, from the previous-runs archive: columns dp_0, dp_1, dp_2."""
    hv = ",".join("pressure_msl" + s for s in ("", "_previous_day1", "_previous_day2"))
    frames = []
    for a, b in PERIODS:
        b = b or dt.date.today().isoformat()
        for k in range(4):
            try:
                r = requests.get("https://previous-runs-api.open-meteo.com/v1/forecast", timeout=120, params=dict(
                    latitude=f"{PAYERNE[0]},{STRASBOURG[0]}", longitude=f"{PAYERNE[1]},{STRASBOURG[1]}", hourly=hv,
                    models=DP_MODEL, start_date=a, end_date=b, timezone="UTC"))
                if r.status_code == 200:
                    break
            except requests.RequestException:
                pass
            time.sleep(3)
        else:
            raise RuntimeError(f"previous-runs pressure request failed for {a}..{b}")
        pay, stra = [pd.DataFrame(j["hourly"]).assign(time=lambda d: pd.to_datetime(d.time)).set_index("time") for j in r.json()]
        frames.append(pay - stra)
    d = pd.concat(frames)
    d = d[(d.index.hour >= DP_HOURS[0]) & (d.index.hour <= DP_HOURS[1])]
    n_hours = DP_HOURS[1] - DP_HOURS[0] + 1
    out = {}
    for lead, suf in enumerate(("", "_previous_day1", "_previous_day2")):
        col = d["pressure_msl" + suf]
        out[f"dp_{lead}"] = col.resample("D").mean().where(col.resample("D").count() == n_hours)
    return pd.DataFrame(out)


# ---- non-negative fits (plain coefficients the browser can apply) ----
def fit_logistic(X, y, l2=1.0, nonneg=True):
    """Logistic regression with a small ridge penalty and, by default, coefficients >= 0.
    Returns (coef, intercept)."""
    X, y = np.asarray(X, float), np.asarray(y, float)
    n, p = X.shape

    def loss(w):
        z = X @ w[:p] + w[p]
        return np.sum(np.logaddexp(0, z) - y * z) + 0.5 * l2 * np.sum(w[:p] ** 2)

    def grad(w):
        r = 1 / (1 + np.exp(-(X @ w[:p] + w[p]))) - y
        return np.concatenate([X.T @ r + l2 * w[:p], [r.sum()]])

    res = minimize(loss, np.zeros(p + 1), jac=grad, method="L-BFGS-B", bounds=[(0 if nonneg else None, None)] * p + [(None, None)])
    return res.x[:p], res.x[p]


def fit_quantile(X, y, q):
    """Linear quantile regression with coefficients >= 0 (linear programme). Returns (coef, intercept)."""
    X, y = np.asarray(X, float), np.asarray(y, float)
    n, p = X.shape
    # variables: coef (p, >= 0), intercept (free), u+ (n), u- (n);  X b + b0 + u+ - u- = y
    c = np.concatenate([np.zeros(p + 1), np.full(n, q), np.full(n, 1 - q)])
    A = np.hstack([X, np.ones((n, 1)), np.eye(n), -np.eye(n)])
    res = linprog(c, A_eq=A, b_eq=y, bounds=[(0, None)] * p + [(None, None)] + [(0, None)] * (2 * n), method="highs")
    return res.x[:p], res.x[p]


def cross_validate(fit, predict, X, y, folds=5, seed=0):
    """Out-of-fold predictions for a fit(X, y) -> params / predict(params, X) pair."""
    X, y = np.asarray(X, float), np.asarray(y, float)
    idx = np.random.RandomState(seed).permutation(len(y))
    out = np.empty(len(y))
    for part in np.array_split(idx, folds):
        train = np.setdiff1d(idx, part)
        out[part] = predict(fit(X[train], y[train]), X[part])
    return out


def main():
    sun, rad, sun_hourly = observations()
    F = forecasts().join(pressure_gradient())
    cs = pd.Series({d: clear_sky_day(d) for d in F.index})
    # scale the clear-sky reference so that sunny winter days come out near 100 %
    k_raw = (rad / cs).dropna()
    sunny = k_raw[(sun.reindex(k_raw.index) >= 6) & k_raw.index.month.isin(WINTER)]
    scale = float(sunny.median())
    cs = cs * scale
    F["obs_sun"] = sun
    F["obs_k"] = (rad / cs).clip(0, 1.1)
    F["obs_sun_y"] = F.obs_sun.shift(1)
    F["obs_k_y"] = F.obs_k.shift(1)
    for c in [c for c in F.columns if "_rad_" in c]:
        F[c.replace("_rad_", "_k_")] = (F[c] / cs).clip(0, 1.1)
    F = F[F.index.month.isin(WINTER)]
    model = dict(
        version=2, hourMinSun=20, hourMinElevDeg=5, fitted=dt.date.today().isoformat(), station="DWD Konstanz (02712)", lat=LAT, lon=LON,
        clearSkyScale=round(scale, 4), models=MODELS, leads={}, sunMedianFollowsP1=True,
        pressureGradient=dict(model=DP_MODEL, payerne=list(PAYERNE), strasbourg=list(STRASBOURG), hoursUtc=list(DP_HOURS)),
        trainedFrom=str(F.index.min().date()), trainedTo=str(F.dropna(subset=["obs_sun"]).index.max().date()))
    for lead, mm in MODELS_BY_LEAD.items():
        sun_cols = [f"{m}_sun_{lead}" for m in mm] + ["obs_sun_y"]
        k_cols = [f"{m}_k_{lead}" for m in mm] + ["obs_k_y"]
        X = F[sun_cols + ["obs_sun"]].dropna(); ys = X.pop("obs_sun")
        K = F[k_cols + ["obs_k"]].dropna(); yk = K.pop("obs_k")
        entry = dict(models=mm, n=int(len(X)), prob={}, sunQ={}, brightQ={})
        rnd = lambda v: [round(float(c), 5) for c in v]
        for thr in (1, 3):
            y = (ys >= thr).astype(float)
            cv = cross_validate(fit_logistic, lambda p, A: 1 / (1 + np.exp(-(A @ p[0] + p[1]))), X, y)
            coef, b0 = fit_logistic(X, y)
            brier, clim = float(((cv - y) ** 2).mean()), float(y.mean() * (1 - y.mean()))
            if thr == 1:
                p1cv = pd.Series(cv, index=X.index)   # out-of-fold P(>= 1 h), for the median rule below
            entry["prob"][str(thr)] = dict(coef=rnd(coef), intercept=round(float(b0), 5), cvBrier=round(brier, 4), climBrier=round(clim, 4))
            print(f"lead {lead} P(sun>={thr}h): n={len(X)} CV Brier {brier:.3f} (climatology {clim:.3f})  coef {rnd(coef)}")
        # P(>= 1 h) with the pressure gradient as one more input (used when the browser has it)
        XD = F[sun_cols + [f"dp_{lead}", "obs_sun"]].dropna(); yd = (XD.pop("obs_sun") >= 1).astype(float)
        cv = cross_validate(fit_logistic, lambda p, A: 1 / (1 + np.exp(-(A @ p[0] + p[1]))), XD, yd)
        cv0 = cross_validate(fit_logistic, lambda p, A: 1 / (1 + np.exp(-(A @ p[0] + p[1]))), XD.iloc[:, :-1], yd)
        coef, b0 = fit_logistic(XD, yd)
        brier, clim = float(((cv - yd) ** 2).mean()), float(yd.mean() * (1 - yd.mean()))
        p1cv[XD.index] = cv                          # as in the browser: with the gradient where there is one
        entry["prob"]["1dp"] = dict(coef=rnd(coef), intercept=round(float(b0), 5), cvBrier=round(brier, 4), climBrier=round(clim, 4), n=int(len(XD)))
        print(f"lead {lead} P(sun>=1h) + pressure gradient: n={len(XD)} CV Brier {brier:.3f} (same days without it {float(((cv0 - yd) ** 2).mean()):.3f})  coef {rnd(coef)}")
        for name, XX, yy, key in (("sun hours", X, ys, "sunQ"), ("brightness", K, yk, "brightQ")):
            for q in (0.1, 0.5, 0.9):
                coef, b0 = fit_quantile(XX, yy, q)
                entry[key][str(q)] = dict(coef=rnd(coef), intercept=round(float(b0), 5))
            med = cross_validate(lambda A, b: fit_quantile(A, b, 0.5), lambda p, A: A @ p[0] + p[1], XX, yy)
            lo = cross_validate(lambda A, b: fit_quantile(A, b, 0.1), lambda p, A: A @ p[0] + p[1], XX, yy)
            hi = cross_validate(lambda A, b: fit_quantile(A, b, 0.9), lambda p, A: A @ p[0] + p[1], XX, yy)
            if key == "sunQ":   # the browser sets the median by P(>= 1 h): 0 h below 50 %, else >= 1 h
                entry[key]["cvMAEnoRule"] = round(float(np.abs(med - yy).mean()), 4)
                med, lo, hi = (pd.Series(np.clip(v, 0, 9), index=yy.index) for v in (med, lo, hi))
                med = med.where(p1cv >= 0.5, 0).where((p1cv < 0.5) | (med >= 1), 1.0)
                lo, hi = np.minimum(lo, med), np.maximum(hi, med)
            entry[key]["cvMAE"] = round(float(np.abs(med - yy).mean()), 4)
            entry[key]["cvCoverage"] = round(float(((yy >= lo - 1e-9) & (yy <= hi + 1e-9)).mean()), 3)
            print(f"lead {lead} {name}: CV MAE of median {entry[key]['cvMAE']:.3f}, 10-90 % band covers {entry[key]['cvCoverage']:.0%}  median coef {entry[key]['0.5']['coef']}")
        # hourly: P(>= 20 min sun in the hour) from the two daily probabilities and the time of day
        logit = lambda q: np.log(np.clip(q, 1e-3, 1 - 1e-3) / (1 - np.clip(q, 1e-3, 1 - 1e-3)))
        prob = lambda t, A: 1 / (1 + np.exp(-(A @ np.array(entry["prob"][t]["coef"], float) + entry["prob"][t]["intercept"])))
        pd1, pd3 = [prob(t, X.values.astype(float)) for t in ("1", "3")]
        dpv = F[f"dp_{lead}"].reindex(X.index)
        has = dpv.notna().values          # the browser uses "1dp" whenever it has the pressure gradient
        pd1[has] = prob("1dp", np.column_stack([X.values.astype(float), dpv.values])[has])
        rows, yh = [], []
        for day, a, b in zip(X.index, logit(pd1), logit(pd3)):
            for hour_end in range(5, 20):
                se, hn = sun_geometry(day, hour_end)
                obs_h = sun_hourly.get(day + pd.Timedelta(hours=hour_end), np.nan)
                if se < HOUR_MIN_ELEV or np.isnan(obs_h):
                    continue
                rows.append([a, b, se, hn, hn * hn]); yh.append(float(obs_h >= HOUR_MIN_SUN))
        coef, b0 = fit_logistic(np.array(rows), np.array(yh), nonneg=False)
        entry["hourly"] = dict(features=["logit P(day>=1h)", "logit P(day>=3h)", "sin(elevation)", "hours from solar noon", "(hours from solar noon)^2"],
                               coef=rnd(coef), intercept=round(float(b0), 5), n=len(yh), baseRate=round(float(np.mean(yh)), 3))
        print(f"lead {lead} hourly P(>=20 min): n={len(yh)} hours, base rate {np.mean(yh):.2f}, coef {rnd(coef)} intercept {b0:.3f}")
        model["leads"][str(lead)] = entry
    js = ("// Generated by fit_fog_model.py - do not edit by hand.\n"
          "// Coefficients of the Konstanz fog post-processing model (see js/fogPanel.js).\n"
          "window.FogModel = " + json.dumps(model, indent=1) + ";\n")
    open("js/fogModel.js", "w").write(js)
    F.to_csv("fog_model_training_data.csv")
    print("wrote js/fogModel.js; training days per lead:", {k: v["n"] for k, v in model["leads"].items()}, "clear-sky scale", round(scale, 3))


if __name__ == "__main__":
    main()
