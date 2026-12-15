"""Where a cue lands in the mix's sample window.

`t` is the film time the cue is aligned to, `length` the sound's length in
samples, and `peak_at` the sample of its loudest moment. `align` "peak" puts
that moment on `t`, "end" its last sample, "start" its first. Returns the
unclamped start `i` and the clipped window [a, b) in the mix.
"""


def cue_span(t, length, peak_at, align, total, sr):
    if align not in ("peak", "end", "start"):
        raise ValueError(f"align must be peak, end or start, got {align!r}")
    offset = {"peak": peak_at, "end": length, "start": 0}[align]
    i = int(t * sr) - offset
    return i, max(0, i), min(total, i + length)
