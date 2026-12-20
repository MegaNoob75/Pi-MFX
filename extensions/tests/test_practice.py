#!/usr/bin/env python3
"""Maintainer-run Phase 3 theory/scoring checks. No device or player data touched."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "pigts"


def load(name):
    spec = importlib.util.spec_from_file_location("phase3_" + name, ROOT / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


music, practice = load("music"), load("practice")


class TheoryTests(unittest.TestCase):
    def test_all_families_generate_playable_targets(self):
        for family in music.FAMILIES:
            with self.subTest(family=family):
                config = music.settings({"family": family})
                if family == "threeNps":
                    shape=music.scale_positions(config)[0]
                    config=music.settings({"scalePosition":shape["id"],"fromFret":shape["fromFret"],"toFret":shape["toFret"]},config)
                plan = music.plan(config)
                self.assertTrue(plan["steps"])
                board = music.positions(plan["settings"])
                for step in plan["steps"]:
                    cell = next(cell for cell in board if cell["string"] == step["position"]["string"] and cell["fret"] == step["position"]["fret"])
                    self.assertTrue(set(step["accepts"]) & set(cell["pitches"]))

    def test_capo_and_octave_course_positions(self):
        cells = music.positions(music.settings({"courses": [[40, 52]], "capo": 2, "fromFret": 0, "toFret": 1}))
        self.assertEqual(cells[0]["pitches"], [42, 54])
        self.assertEqual(cells[1]["pitches"], [43, 55])

    def test_three_octaves_and_direction(self):
        up = music.plan(music.settings({"family": "scale", "octaves": 3, "toFret": 24, "direction": "up"}))["steps"]
        down = music.plan(music.settings({"family": "scale", "octaves": 3, "toFret": 24, "direction": "down"}))["steps"]
        self.assertEqual(up[-1]["midi"] - up[0]["midi"], 36)
        self.assertEqual([item["midi"] for item in down], [item["midi"] for item in reversed(up)])

    def test_single_string_impossible_octaves_are_explained(self):
        with self.assertRaisesRegex(ValueError, "don't fit"):
            music.plan(music.settings({"family": "scale", "strings": [0], "octaves": 3}))

    def test_custom_scale_and_tuning_round_trip(self):
        config = music.settings({"courses": [[38], [45], [50], [55], [59], [64]], "scale": "custom", "customFormula": [0, 2, 4, 7, 9],
                                 "customScales": [{"name": "Five", "intervals": [0, 2, 4, 7, 9]}]})
        self.assertEqual(music.settings({}, config), config)
        self.assertEqual(music.intervals(config), [0, 2, 4, 7, 9])

    def test_bad_settings_are_rejected(self):
        for patch in ({"customFormula": [0, 3, 3]}, {"courses": []}, {"strings": [9]}, {"permutation": "1123"}, {"capo": 12, "toFret": 24}, {"bpm": True}):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                music.settings(patch)

    def test_random_order_is_reproducible(self):
        config = music.settings({})
        self.assertEqual(music.plan(config, 42), music.plan(config, 42))
        self.assertNotEqual(music.plan(config, 42)["steps"], music.plan(config, 43)["steps"])

    def test_comparison_key_preserves_musical_settings(self):
        original = music.settings({})
        self.assertEqual(music.signature(original), music.signature(music.settings({"labels": "none", "handedness": "left"})))
        self.assertNotEqual(music.signature(original), music.signature(music.settings({"root": 2})))


class ScoringTests(unittest.TestCase):
    def test_held_display_label_cannot_score_a_note(self):
        session=self.session();midi=session.target()["midi"]
        for frame in range(0,12000,480):
            reading={"valid":False,"noteActive":False,"rms":0,"events":[{"kind":"attack","id":1,"frame":0}] if frame==0 else [],
                     "display":{"note":{"midi":midi,"midiFloat":midi},"held":True}}
            session.feed(reading,frame,480,48000,frame,session.bpm,True,.0025)
        self.assertEqual(session.correct,0)
    def test_visual_quarter_uses_audio_frames_and_keeps_count_in_negative(self):
        session=practice.Session(music.plan(music.settings({"mode":"timed"})),"p",False,{})
        session.round_origin=96000;session.rate=48000;session.bpm=120;session.frame=48000
        self.assertEqual(session.state()["visualQuarter"],-2)
        session.frame=120000
        self.assertEqual(session.state()["visualQuarter"],1)

    def session(self, **patch):
        config = music.settings({"family": "scale", "rounds": 1, "duration": 0, "click": False, **patch})
        return practice.Session(music.plan(config), "player", False, {"reference": 440})

    def feed(self, session, frame, midi=None, event=None, valid=True, playing=True, bpm=None):
        reading = {"valid": valid, "noteActive": valid, "rms": .1 if midi is not None else 0, "midi": round(midi or 0),
                   "midiFloat": midi or 0, "windowMs": 40, "events": [event] if event else []}
        session.feed(reading, frame, 480, 48000, frame, bpm or session.bpm, playing, .0025)

    def play(self, session, frame, midi, event_id=1):
        self.feed(session, frame, midi, {"kind": "attack", "id": event_id, "frame": frame})
        for offset in range(480, 2881, 480):
            self.feed(session, frame + offset, midi)

    def test_wait_hits_advance_and_held_note_does_not_repeat(self):
        session = self.session()
        midi = session.target()["midi"]
        self.play(session, 0, midi)
        self.assertEqual(session.correct, 1)
        for frame in range(3360, 10000, 480):
            self.feed(session, frame, midi)
        self.assertEqual(session.correct, 1)
        self.assertEqual(session.wrong, 0)

    def test_wrong_attack_counted_once(self):
        session = self.session()
        midi = session.target()["midi"] + 1
        self.play(session, 0, midi)
        for frame in range(3360, 12000, 480):
            self.feed(session, frame, midi)
        self.assertEqual(session.wrong, 1)
        self.assertEqual(session.index, 0)

    def test_octave_mistake_has_actionable_feedback(self):
        session=self.session();midi=session.target()["midi"]+12
        self.play(session,0,midi)
        for frame in range(3360,12000,480):self.feed(session,frame,midi)
        self.assertEqual(session.wrong,1)
        self.assertIn("octave",session.feedback);self.assertIn("too high",session.feedback)

    def test_silent_timed_target_is_missed(self):
        session = self.session(mode="timed")
        self.feed(session, 0, valid=False)
        late = int(session.round_origin + 48000 * .3)
        self.feed(session, late, valid=False)
        self.assertEqual(session.missed, 1)

    def test_uncertain_timed_target_is_neutral(self):
        session = self.session(mode="timed")
        self.feed(session, 0, valid=False)
        start = int(session.round_origin)
        self.feed(session, start, 60, valid=False)
        self.feed(session, start + 14400, 60, valid=False)
        self.assertEqual(session.ungraded, 1)
        self.assertEqual(session.missed, 0)

    def test_timing_uses_corrected_audio_onset(self):
        session = self.session(mode="timed")
        self.feed(session, 0, valid=False)
        start = int(session.round_origin)
        midi = session.target()["midi"]
        self.feed(session, start, midi, {"kind": "attack", "id": 1, "frame": start, "correctedFrame": start + 480})
        for offset in range(480, 2881, 480):
            self.feed(session, start + offset, midi)
        self.assertEqual(session.correct, 1)
        self.assertEqual(session.timing, [10])

    def test_free_mode_never_marks_wrong_notes(self):
        session = self.session(mode="free", duration=1)
        self.feed(session, 0, 89, {"kind": "attack", "id": 1, "frame": 0})
        self.feed(session, 48000, 89)
        self.assertTrue(session.result["completed"])
        self.assertEqual(session.wrong, 0)
        self.assertEqual(session.attacks, 1)

    def test_ladder_waits_for_matching_engine_tempo(self):
        session = self.session(mode="timed", rounds=2, ladder=True)
        session.round_correct = len(session.plan["steps"])
        session.index = len(session.plan["steps"]) - 1
        session._advance(48000)
        self.assertEqual(session.bpm, 85)
        self.assertTrue(session.awaiting_tempo)
        self.feed(session, 48000, bpm=80)
        self.assertIsNone(session.round_origin)
        self.feed(session, 48480, bpm=85)
        self.assertFalse(session.awaiting_tempo)
        self.assertIsNotNone(session.round_origin)

    def test_interrupted_result_is_idempotent_and_simulation_is_excluded(self):
        session = self.session()
        self.play(session, 0, session.target()["midi"])
        session.finish(False, "Input interrupted")
        progress = {}
        practice.record(progress, session.result)
        practice.record(progress, session.result)
        self.assertEqual(progress["practiceTotals"]["sessions"], 1)
        self.assertEqual(progress["practiceSessions"][0]["correct"], 1)
        self.assertFalse(progress["practiceSessions"][0]["completed"])
        preview = self.session(); preview.simulated = True; preview.finish(True)
        practice.record(progress, preview.result)
        self.assertEqual(progress["practiceTotals"]["sessions"], 1)

    def test_compact_state_keeps_identity_and_order_without_plan(self):
        state = self.session().state()
        self.assertEqual(state["profile"], "player")
        self.assertIn("frame", state)
        self.assertNotIn("plan", state)


if __name__ == "__main__":
    unittest.main()
