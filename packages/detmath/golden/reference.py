"""Golden input vectors and high-precision reference values for @arcward/detmath.

Reference source: mpmath (https://mpmath.org), evaluated at 256 bits of precision and
rounded once to the nearest float64 (ties to even, subnormals included). Run with
`python3 golden/reference.py` from packages/detmath (needs `pip install mpmath`); it
rewrites the `in` and `ref` fields of golden/vectors.json. Then run
`pnpm golden:update` to pin `out`, the bits our implementation returns.

Inputs come from a fixed list of edge cases plus a seeded random.Random stream, so
rerunning the script gives the same file.
"""

import json
import math
import os
import random
import struct

import mpmath
from mpmath import mp, mpf

mp.prec = 256

def bits(x: float) -> str:
    return struct.pack('>d', x).hex().upper()

def to_double(v) -> float:
    """Round an mpf to the nearest float64 (ties to even), with gradual underflow."""
    if mpmath.isnan(v):
        return math.nan
    if mpmath.isinf(v):
        return math.inf if v > 0 else -math.inf
    if v == 0:
        return 0.0
    tiny = mpf(2) ** -1022
    if abs(v) < tiny:
        n = int(mpmath.nint(v * mpf(2) ** 1074))  # nint rounds ties to even
        return float(n) * 2.0 ** -1074 if n != 0 else (0.0 if v > 0 else -0.0)
    with mp.workprec(53):
        r = +v
    return float(r)  # exact, or +-inf on overflow

def ref1(fn, odd=False):
    def f(x):
        if math.isnan(x):
            return math.nan
        if odd and x == 0:
            return x  # mpf has no signed zero; odd functions keep the sign of zero
        return to_double(fn(mpf(x)))
    return f

rng = random.Random(20261208)

def rand_mag(lo_exp, hi_exp, signed=True):
    m = 1 + rng.random()
    e = rng.randint(lo_exp, hi_exp)
    v = math.ldexp(m, e)
    return -v if signed and rng.random() < 0.5 else v

PI = math.pi
EDGE = [0.0, -0.0, 5e-324, -5e-324, 2.2250738585072014e-308, 1e-300, 2.0**-30, 2.0**-27,
        1e-8, 0.1, 0.5, 1.0, -1.0, 2.0, 10.0, 1e10, 1e22, 1e300, 1.7976931348623157e308,
        -1.7976931348623157e308, math.inf, -math.inf, math.nan]

def trig_inputs():
    xs = list(EDGE)
    for k in list(range(-16, 17)) + [1000, 2**10, 2**15, 2**19, 2**20, 2**21, -2**21]:
        xs.append(k * (PI / 2))  # multiples of pi/2, rounded to double
    xs += [2.0**20 * PI, -(2.0**20) * PI, math.nextafter(2.0**20 * PI, 0)]
    for _ in range(12):  # doubles nearest to n * pi/2 in the extended fast range: hard cancellation
        x = float(rng.randrange(2**19, 2**22) * (mpmath.pi / 2))
        xs += [x, math.nextafter(x, 0), math.nextafter(x, math.inf)]
    while len(xs) < 290:
        r = rng.random()
        if r < 0.4:
            xs.append(rng.uniform(-2 * PI, 2 * PI))
        elif r < 0.8:
            xs.append(rand_mag(-30, 22))  # up to about 2^20 * pi
        else:
            xs.append(rand_mag(23, 1023))
    return [[x] for x in xs]

def generic_inputs(lo, hi, extra=()):
    xs = list(EDGE) + list(extra)
    while len(xs) < 260:
        xs.append(rand_mag(lo, hi))
    return [[x] for x in xs]

def exp_inputs():
    xs = list(EDGE) + [709.782712893384, 709.79, -745.1332191019411, -745.14, -708.4, -720.0,
                       0.34657359027997264, 1.0397207708399179, math.log(2), -math.log(2)]
    while len(xs) < 260:
        r = rng.random()
        xs.append(rng.uniform(-745, 710) if r < 0.5 else rand_mag(-40, 9))
    return [[x] for x in xs]

def log_inputs():
    xs = list(EDGE) + [math.nextafter(1.0, 0), math.nextafter(1.0, 2), 1 + 2.0**-21, 1 - 2.0**-21,
                       math.e, 0.7071067811865476, 1.4142135623730951]
    while len(xs) < 260:
        r = rng.random()
        if r < 0.3:
            xs.append(rng.uniform(0.5, 2.0))
        elif r < 0.9:
            xs.append(rand_mag(-1074 + 53, 1023, signed=False))
        else:
            xs.append(rng.random() * 2.0**-1022)  # subnormal
    return [[x] for x in xs]

def pair_inputs(gen, edge_pairs, n=260):
    ps = [list(p) for p in edge_pairs]
    while len(ps) < n:
        ps.append(list(gen()))
    return ps

SPECIAL = [0.0, -0.0, 1.0, -1.0, 0.5, 2.0, -2.0, 3.0, -3.0, math.inf, -math.inf, math.nan, 1e300, 1e-300]

def atan2_ref(y, x):
    if math.isnan(x) or math.isnan(y):
        return math.nan
    if math.isinf(x) or math.isinf(y) or x == 0 or y == 0:
        return math.atan2(y, x)  # exact special cases, C99 Annex F (same as ECMAScript)
    return to_double(mpmath.atan2(mpf(y), mpf(x)))

def pow_ref(x, y):
    if math.isnan(y):
        return math.nan
    if y == 0:
        return 1.0
    if math.isnan(x):
        return math.nan
    if math.isinf(y) and abs(x) == 1:
        return math.nan  # ECMAScript differs from C here
    y_odd = (not math.isinf(y)) and y == math.floor(y) and abs(y) < 2.0**53 and int(y) % 2 == 1
    if math.isinf(y):
        return math.inf if (abs(x) > 1) == (y > 0) else 0.0
    if math.isinf(x) or x == 0:
        # ECMAScript Number::exponentiate, written out from the spec text
        mag = 0.0 if (x == 0) == (y > 0) else math.inf
        neg = math.copysign(1.0, x) < 0
        return -mag if (y_odd and neg) else mag
    if x < 0 and y != math.floor(y):
        return math.nan
    v = mpmath.power(mpf(x), mpf(y))
    if abs(v) > mpf(2) ** 1100:
        return math.copysign(math.inf, float(mpmath.sign(v)))
    return to_double(v)

def hypot_ref(x, y):
    if math.isinf(x) or math.isinf(y):
        return math.inf
    if math.isnan(x) or math.isnan(y):
        return math.nan
    return to_double(mpmath.sqrt(mpf(x) ** 2 + mpf(y) ** 2))

def main():
    pairs_atan2 = [(a, b) for a in SPECIAL for b in SPECIAL[:12]]
    pairs_pow = [(a, b) for a in SPECIAL for b in SPECIAL]
    pairs_hypot = [(a, b) for a in SPECIAL for b in SPECIAL[:12]] + [
        (1e308, 1e308), (3e-320, 4e-320), (1e200, 1e-200), (3.0, 4.0)]

    def pow_gen():
        r = rng.random()
        if r < 0.4:
            return rng.uniform(0, 10), rng.uniform(-50, 50)
        if r < 0.6:
            return rng.uniform(-10, 0), float(rng.randint(-60, 60))
        if r < 0.8:
            # x near 1, large y (below 2^31: see the dpow doc comment for larger y)
            return 1 + rng.uniform(-1e-7, 1e-7), rand_mag(20, 30)
        return rand_mag(-60, 60, signed=False), rand_mag(-10, 6)

    specs = {
        'dsin': (trig_inputs(), lambda x: ref1(mpmath.sin, True)(x)),
        'dcos': (trig_inputs(), lambda x: ref1(mpmath.cos)(x)),
        'dtan': (trig_inputs(), lambda x: ref1(mpmath.tan, True)(x)),
        'datan': (generic_inputs(-40, 70, [0.4375, 0.6875, 1.1875, 2.4375, 2.0**66]),
                  lambda x: math.copysign(PI / 2, x) if math.isinf(x) else ref1(mpmath.atan, True)(x)),
        'datan2': (pair_inputs(lambda: (rand_mag(-60, 60), rand_mag(-60, 60)), pairs_atan2), atan2_ref),
        'dexp': (exp_inputs(), lambda x: (0.0 if x == -math.inf else ref1(mpmath.exp)(x))),
        'dlog': (log_inputs(), lambda x: (math.nan if (x < 0 or math.isnan(x)) else
                                          -math.inf if x == 0 else math.inf if math.isinf(x)
                                          else to_double(mpmath.log(mpf(x))))),
        'dpow': (pair_inputs(pow_gen, pairs_pow), pow_ref),
        'dhypot': (pair_inputs(lambda: (rand_mag(-1074 + 60, 1023), rand_mag(-1074 + 60, 1023))
                               if rng.random() < 0.3 else (rand_mag(-20, 20), rand_mag(-20, 20)),
                               pairs_hypot), hypot_ref),
    }
    # Exact helpers: pinned only (no reference); see src/golden.test.ts.
    helper_inputs = {
        'clamp': pair_inputs(lambda: (rng.uniform(-3, 3), -1.0, 1.5), [(math.nan, 0, 1), (-0.0, 0, 1)]),
        'lerp': pair_inputs(lambda: (rand_mag(-10, 10), rand_mag(-10, 10), rng.uniform(-0.5, 1.5)),
                            [(1e300, -1e300, 0.5), (3.0, 7.0, 0.0), (3.0, 7.0, 1.0), (0.1, 0.7, 0.5),
                             (-1e308, 1e308, 0.0), (-1e308, 1e308, 1.0), (-1e308, 1e308, 0.5)]),
        'smoothstep': pair_inputs(lambda: (0.0, 1.0, rng.uniform(-0.5, 1.5)) if rng.random() < 0.5
                                  else (rand_mag(-5, 5), rand_mag(-5, 5), rand_mag(-5, 5)),
                                  [(0.0, 1.0, 0.5), (2.0, 1.0, 1.5), (0.0, 1.0, math.nan)]),
        'fract': [[x] for x in generic_inputs(-60, 60, [-1e-20, -5e-324, 2.5, -2.5, 4503599627370495.5])],
        'floorMod': pair_inputs(lambda: (rand_mag(-10, 40), rand_mag(-3, 25)),
                                [(-1e-20, 5.0), (7.0, -3.0), (-7.0, 3.0), (-0.0, 3.0), (5.0, 0.0),
                                 (math.inf, 2.0), (2.0, math.inf), (-2.0, math.inf)]),
    }
    out = {}
    for name, (inputs, ref) in specs.items():
        out[name] = [{'in': [bits(v) for v in xs], 'ref': bits(ref(*xs))} for xs in inputs]
    for name, inputs in helper_inputs.items():
        rows = []
        for xs in inputs:
            xs = xs[0] if len(xs) == 1 and isinstance(xs[0], list) else xs
            rows.append({'in': [bits(float(v)) for v in xs]})
        out[name] = rows
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'vectors.json')
    old = {}
    if os.path.exists(path):
        with open(path) as fh:
            old = json.load(fh)
    # Keep pinned outputs for unchanged inputs.
    for name, rows in out.items():
        prev = {tuple(r['in']): r.get('out') for r in old.get(name, [])}
        for r in rows:
            if prev.get(tuple(r['in'])):
                r['out'] = prev[tuple(r['in'])]
    with open(path, 'w') as fh:
        fh.write('{\n')
        names = list(out)
        for i, name in enumerate(names):
            fh.write(f'  "{name}": [\n')
            rows = out[name]
            for j, r in enumerate(rows):
                fh.write('    ' + json.dumps(r, separators=(', ', ': ')) + (',' if j < len(rows) - 1 else '') + '\n')
            fh.write('  ]' + (',' if i < len(names) - 1 else '') + '\n')
        fh.write('}\n')
    print({k: len(v) for k, v in out.items()})

if __name__ == '__main__':
    main()
