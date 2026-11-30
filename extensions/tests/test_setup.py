#!/usr/bin/env python3
"""Maintainer-run walkthrough checks; no sound device or installed data touched."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "pigts"


def load(name):
    spec = importlib.util.spec_from_file_location("test_setup_" + name, ROOT / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


setup = load("setup")
detector = load("detector")


class WalkthroughTests(unittest.TestCase):
    def setUp(self):
        self.original = detector.configuration({"reference": 442, "gate": .02})
        self.flow = setup.Walkthrough("player", self.original, self.original, "Standard guitar")

    def test_noise_suggestion_does_not_modify_original(self):
        self.flow.noise_finished({"ok": True, "noiseRms": .001, "suggestedGate": .0035})
        self.assertEqual(self.flow.proposed["gate"], .0035)
        self.assertEqual(self.flow.original["gate"], .02)
        self.assertEqual(self.original["gate"], .02)

    def play_levels(self, rms=.1, clipped=False):
        self.flow.noise_finished({"ok": True, "noiseRms": .001, "suggestedGate": .0035})
        self.flow.begin("levels")
        for index in range(40):
            self.flow.feed({"rms": rms, "clipped": clipped}, index * 4800, 4800, 48000)

    def test_normal_volume_passes_and_clipping_requests_retry(self):
        self.play_levels()
        self.assertTrue(self.flow.levels["ok"])
        self.play_levels(clipped=True)
        self.assertFalse(self.flow.levels["ok"])
        self.assertIn("too loud", self.flow.message)

    def test_quiet_guitar_does_not_pass(self):
        self.play_levels(rms=.001)
        self.assertFalse(self.flow.levels["ok"])
        self.assertIn("not hearing enough", self.flow.message)

    def test_correct_open_note_needs_sustained_evidence(self):
        self.play_levels()
        self.flow.begin("pitch")
        self.flow.feed({"valid": True, "midiFloat": 40}, 0, 4800, 48000)
        self.assertEqual(self.flow.stage, "pitch")
        for index in range(1, 5):
            self.flow.feed({"valid": True, "midiFloat": 40.1}, index * 4800, 4800, 48000)
        self.assertTrue(self.flow.pitch["ok"])

    def test_wrong_note_has_actionable_instruction(self):
        self.play_levels()
        self.flow.begin("pitch")
        for index in range(80):
            self.flow.feed({"valid": True, "midiFloat": 45}, index * 4800, 4800, 48000)
        self.assertFalse(self.flow.pitch["ok"])
        self.assertIn("E2", self.flow.message)
        self.assertIn("Tuner", self.flow.message)

    def test_unreliable_timing_is_never_offered(self):
        self.flow.timing_finished({"completed": True, "timingSamples": 12, "timingSpreadMs": 100, "suggestedOffsetMs": 30})
        self.flow.stage = "review"
        self.assertFalse(self.flow.state()["timingAvailable"])

    def test_consistent_timing_is_optional_at_review(self):
        self.flow.timing_finished({"completed": True, "timingSamples": 12, "timingSpreadMs": 8, "suggestedOffsetMs": 30})
        self.flow.stage = "review"
        self.assertTrue(self.flow.state()["timingAvailable"])
        self.assertEqual(self.flow.proposed["timingOffsetMs"], self.original["timingOffsetMs"])


if __name__ == "__main__":
    unittest.main()
