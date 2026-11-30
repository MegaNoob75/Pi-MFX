#!/usr/bin/env python3
"""Maintainer-run arcade rules checks; no hardware or installed player data touched."""
import importlib.util
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1] / "pigts"
spec = importlib.util.spec_from_file_location("test_arcade_rules", ROOT / "arcade.py")
arcade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(arcade)


class ArcadeTests(unittest.TestCase):
    def session(self, game="noteHunt", **options):
        lesson = arcade.plan(arcade.music.settings({}), arcade.settings({"game": game, **options}), 42)
        return arcade.session_class(lesson)(lesson, "player", False, {"reference": 440})

    def feed(self, session, frame, midi=None, valid=True, attack=None):
        events = [{"kind": "attack", "id": attack, "frame": frame}] if attack is not None else []
        reading = {"valid": valid, "noteActive": valid, "rms": .1 if midi is not None else 0,
                   "midiFloat": midi or 0, "midi": round(midi or 0), "windowMs": 40, "events": events}
        session.feed(reading, frame, 480, 48000, frame, session.bpm, True, .0025)

    def hit(self, session, frame, midi, serial):
        self.feed(session, frame, midi, attack=serial)
        for offset in range(480, 3361, 480):
            self.feed(session, frame+offset, midi)

    def complete(self, session):
        while session.active:
            session.correct += 1
            session._advance(session.frame)

    def test_all_five_games_have_bounded_plans(self):
        for game in arcade.GAMES:
            with self.subTest(game=game):
                session = self.session(game)
                self.assertTrue(1 <= len(session.plan["steps"]) <= 256)
                self.assertEqual(session.state()["arcade"]["game"], game)

    def test_settings_reject_invalid_choices(self):
        for patch in ({"game": "missing"}, {"difficulty": "impossible"}, {"bend": 3}, {"sound": "yes"}):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                arcade.settings(patch)

    def test_four_rhythm_games_use_the_frame_scoring_factory(self):
        for game in arcade.RHYTHM_GAMES:
            session=self.session(game)
            self.assertIsInstance(session,arcade.RhythmGame)
            self.assertEqual(session.mode,"rhythm")
            self.assertIn("guide",session.plan)
            self.assertFalse(session.armed)

    def test_accent_game_cannot_qualify_without_dynamic_success(self):
        session=self.session("accentQuest")
        session.correct=len(session.plan["steps"])
        session.finish(True)
        self.assertFalse(session.result["eligible"])
        self.assertIsNone(session.result["medal"])

    def test_visual_settings_do_not_change_personal_best_category(self):
        config = arcade.music.settings({})
        first = arcade.plan(config, arcade.settings({}), 1)
        minimal = arcade.plan(config, arcade.settings({"quality": "minimal", "motion": "reduced"}), 2)
        expert = arcade.plan(config, arcade.settings({"difficulty": "expert"}), 1)
        self.assertEqual(first["id"], minimal["id"])
        self.assertNotEqual(first["id"], expert["id"])

    def test_shared_detector_scoring_awards_only_fresh_matching_notes(self):
        session = self.session()
        midi = session.target()["midi"]
        self.hit(session, 0, midi, 1)
        self.assertEqual((session.correct, session.score, session.combo), (1, 100, 1))
        for frame in range(3840, 15000, 480):
            self.feed(session, frame, midi)
        self.assertEqual(session.score, 100)

    def test_unclear_gate_is_neutral_and_preserves_combo(self):
        session = self.session()
        session.combo = 4
        self.feed(session, 0, 60, valid=False)
        self.feed(session, 400000, 60, valid=False)
        self.assertEqual((session.ungraded, session.missed, session.combo, session.score), (1, 0, 4, 0))

    def test_silent_gate_is_missed_and_breaks_combo(self):
        session = self.session()
        session.combo = 4
        self.feed(session, 0, valid=False)
        self.feed(session, 400000, valid=False)
        self.assertEqual((session.missed, session.combo), (1, 0))

    def test_wrong_note_breaks_combo_without_negative_points(self):
        session = self.session()
        session.combo = 4
        midi = session.target()["midi"] + 1
        self.hit(session, 0, midi, 1)
        for frame in range(3840, 8000, 480):
            self.feed(session, frame, midi)
        self.assertEqual((session.wrong, session.combo, session.score), (1, 0, 0))

    def test_memory_preview_moves_and_cannot_score(self):
        session = self.session("memoryTrail")
        self.feed(session, 0, session.target()["midi"], attack=1)
        self.feed(session, 36000, session.target()["midi"], attack=2)
        state = session.state()
        self.assertTrue(state["arcade"]["memory"]["preview"])
        self.assertEqual(state["arcade"]["memory"]["offset"], 1)
        self.assertEqual(session.correct, 0)
        end = int(session.memory_end)
        self.feed(session, end, session.target()["midi"])
        self.assertFalse(session.state()["arcade"]["memory"]["preview"])
        self.assertEqual(session.correct, 0)
        self.hit(session, end+480, session.target()["midi"], 3)
        self.assertEqual(session.correct, 1)

    def test_memory_grows_and_reenters_watch_phase(self):
        session = self.session("memoryTrail")
        self.feed(session, 0, valid=False)
        session.memory_end = None
        for _ in range(3):
            session.correct += 1
            session._advance(200000)
        state = session.state()["arcade"]["memory"]
        self.assertTrue(state["preview"])
        self.assertEqual((state["level"], state["length"]), (2, 4))

    def test_bend_target_alone_never_scores(self):
        session = self.session("bendPilot")
        target = session.target()["midi"]
        for frame in range(0, 48000, 480):
            self.feed(session, frame, target)
        self.assertEqual(session.score, 0)
        self.assertEqual(session.bend_stage, "base")

    def test_continuous_bend_and_hold_scores(self):
        session = self.session("bendPilot")
        base = session.target()["bendBase"]
        for frame in range(0, 7200, 480):
            self.feed(session, frame, base)
        self.assertEqual(session.bend_stage, "bend")
        for i in range(1, 11):
            self.feed(session, 7200+(i-1)*480, base+i/10)
        for frame in range(12000, 24000, 480):
            self.feed(session, frame, base+1)
        self.assertEqual(session.correct, 1)
        self.assertEqual(session.score, 100)

    def test_rearticulated_bend_requires_new_base(self):
        session = self.session("bendPilot")
        base = session.target()["bendBase"]
        for frame in range(0, 7200, 480):
            self.feed(session, frame, base)
        self.feed(session, 7200, base+1, attack=2)
        self.assertEqual(session.bend_stage, "base")
        self.assertEqual(session.correct, 0)

    def test_complete_live_run_can_medal_and_set_best(self):
        session = self.session()
        self.complete(session)
        self.assertEqual(session.result["medal"], "gold")
        progress = {}
        arcade.record(progress, session.result)
        arcade.record(progress, session.result)
        self.assertEqual(progress["arcadeTotals"]["sessions"], 1)
        self.assertEqual(progress["arcadeTotals"]["points"], session.score)
        self.assertEqual(progress["arcadeBests"][session.plan["id"]]["score"], session.score)
        self.assertNotIn("practiceTotals", progress)

    def test_assisted_and_interrupted_runs_keep_metrics_without_medals(self):
        for assisted in (True, False):
            session = self.session()
            session.hints = int(assisted)
            if assisted:
                self.complete(session)
            else:
                session.correct = 1; session._advance(0); session.finish(False, "Input lost")
            self.assertFalse(session.result["eligible"])
            self.assertIsNone(session.result["medal"])
            progress = {}; arcade.record(progress, session.result)
            self.assertEqual(progress["arcadeTotals"]["sessions"], 1)
            self.assertNotIn("arcadeBests", progress)

    def test_uncertainty_cannot_earn_medal_or_personal_best(self):
        session = self.session()
        session.ungraded = len(session.plan["steps"]) - 1
        session.correct = 1
        session.finish(True)
        self.assertFalse(session.result["eligible"])
        self.assertIsNone(session.result["medal"])

    def test_simulated_runs_never_enter_progress(self):
        session = self.session(); session.simulated = True; self.complete(session)
        progress = {}; arcade.record(progress, session.result)
        self.assertEqual(progress, {})

    def test_practice_and_arcade_aggregates_remain_separate(self):
        session = self.session(); self.complete(session)
        progress = {"practiceTotals": {"sessions": 8}}
        arcade.record(progress, session.result)
        self.assertEqual(progress["practiceTotals"], {"sessions": 8})
        self.assertEqual(progress["arcadeTotals"]["byGame"]["noteHunt"]["runs"], 1)


if __name__ == "__main__":
    unittest.main()
