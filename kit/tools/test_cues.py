"""The cue placement window: start, peak and end alignment, clipped to the mix."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "audio"))
from cues import cue_span  # noqa: E402


class CueTest(unittest.TestCase):
    def test_start_puts_the_first_sample_on_t(self):
        self.assertEqual(cue_span(1.0, 4800, 1200, "start", 48000 * 10, 48000), (48000, 48000, 52800))

    def test_peak_puts_the_loudest_sample_on_t(self):
        self.assertEqual(cue_span(1.0, 4800, 1200, "peak", 48000 * 10, 48000), (46800, 46800, 51600))

    def test_end_puts_the_last_sample_on_t(self):
        self.assertEqual(cue_span(1.0, 4800, 1200, "end", 48000 * 10, 48000), (43200, 43200, 48000))

    def test_a_cue_that_starts_before_the_film_is_clipped(self):
        i, a, b = cue_span(0.0, 4800, 1200, "peak", 48000 * 10, 48000)
        self.assertEqual((i, a, b), (-1200, 0, 3600))

    def test_a_cue_that_runs_past_the_end_is_clipped(self):
        i, a, b = cue_span(9.99, 4800, 0, "start", 48000 * 10, 48000)
        self.assertEqual((i, a, b), (479520, 479520, 480000))

    def test_an_unknown_align_is_refused(self):
        with self.assertRaises(ValueError):
            cue_span(1.0, 10, 0, "middle", 100, 48000)


if __name__ == "__main__":
    unittest.main()
