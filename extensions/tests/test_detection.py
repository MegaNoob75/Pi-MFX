#!/usr/bin/env python3
"""Pi-run Phase 2 checks; no audio device or installed user data is touched."""
import importlib.util
import math
import os
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1] / "pigts"


def component(name):
    spec = importlib.util.spec_from_file_location("test_" + name, ROOT / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


detector = component("detector")
checks = component("checks")
service_module = component("service")


class CalibrationTests(unittest.TestCase):
    def test_optional_timbre_is_off_by_default_and_only_reconfigures_on_change(self):
        from unittest.mock import patch
        d=detector.Detector(required=False)
        self.assertFalse(d.timbre_enabled)
        with patch.object(d,"configure",wraps=d.configure) as configure:
            d.set_timbre(False);d.set_timbre(True);d.set_timbre(True);d.set_timbre(False)
            self.assertEqual(configure.call_count,2)
        d.close()
    def test_invalid_config_rejected(self):
        for patch in ({"gate": float("nan")}, {"reference": 0}, {"tuning": []}, {"mode": "unknown"}, {"timingOffsetMs": 1000}):
            with self.assertRaises(ValueError):
                detector.configuration(patch)

    def test_noise_calibration_and_silence(self):
        tracker = checks.Checks()
        tracker.noise_start()
        for frame in range(0, 48000 * 3, 256):
            tracker.feed({"rms": .001}, frame, 256, 48000, False)
        self.assertTrue(tracker.noise_result["ok"])
        self.assertAlmostEqual(tracker.noise_result["suggestedGate"], .0035)

    def test_stream_gap_cancels_check(self):
        tracker = checks.Checks()
        tracker.start({"kind": "sustain"}, detector.configuration({}), False)
        tracker.gap()
        self.assertIsNone(tracker.active)
        self.assertFalse(tracker.result["completed"])

    def test_timing_suggestion_preserves_existing_offset(self):
        tracker = checks.Checks()
        tracker.start({"kind": "timing", "duration": 5}, detector.configuration({"timingOffsetMs": 12}), False)
        for i in range(12):
            reading = {"rms": .1, "events": [{"kind": "attack", "timingErrorMs": 8}]}
            tracker.feed(reading, i * 24000, 256, 48000, True)
        self.assertTrue(tracker.result["completed"])
        self.assertEqual(tracker.result["suggestedOffsetMs"], 20)

    def test_ambiguous_unison_open_pitches_are_not_counted_as_strings(self):
        tracker = checks.Checks()
        tracker.start({"kind": "openStrings", "duration": 5}, detector.configuration({"tuning": [40, 40]}), False)
        tracker.feed({"valid": True, "midiFloat": 40, "rms": .1}, 0, 256, 48000, False)
        tracker.finish(True)
        self.assertEqual(tracker.result["matchedOpenPitches"], 1)
        self.assertEqual(tracker.result["openPitchTargets"], 1)


@unittest.skipUnless(os.environ.get("PIGTS_NATIVE_LIBRARY"), "set PIGTS_NATIVE_LIBRARY to the Pi-built detector")
class NativeIntegrationTests(unittest.TestCase):
    def test_chord_identity_uses_audio_not_expected_answer(self):
        detector = self.service.detector
        for notes, wanted in (([48,52,55],"C"),([48,51,55],"Cm"),([43,47,50,53],"G7"),([48,52,55,59],"Cmaj7")):
            with self.subTest(chord=wanted):
                detector.configure({"mode":"chord","expectedChord":[57,60,64]})
                for frame in range(0,48000*2,256):
                    samples=[]
                    for i in range(256):
                        t=(frame+i)/48000
                        sample=sum(.14/len(notes)*(math.sin(2*math.pi*440*2**((m-69)/12)*t)+.25*math.sin(4*math.pi*440*2**((m-69)/12)*t)) for m in notes)
                        samples.append(sample)
                    reading=detector.process(samples,48000,frame,frame,80,False)
                identity=reading["chord"]["identification"]
                self.assertEqual(identity["status"],"identified")
                self.assertEqual(identity["name"],wanted)
                self.assertFalse(reading["chord"]["match"])

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="pigts-detection-tests-")
        root = Path(self.temporary.name)
        self.service = service_module.Service(root / "data", root / "runtime")

    def tearDown(self):
        self.service.detector.close()
        self.service.socket.close()
        self.temporary.cleanup()

    def tone(self, frequency=110, frame=0, seconds=.25):
        last = None
        for offset in range(0, int(48000 * seconds), 256):
            samples = [.2 * math.sin(2 * math.pi * frequency * (frame + offset + i) / 48000) for i in range(256)]
            self.service.process_audio(samples, 48000, frame + offset, frame + offset, 120, True)
            last = self.service.detector.latest
        return last

    def test_pitch_positions_and_frame_timestamps(self):
        result = self.tone()
        self.assertTrue(result["valid"])
        self.assertLess(abs(result["frequency"] - 110), 1)
        self.assertTrue(result["positionInferred"])
        events = self.service.pending_events
        self.assertTrue(any(event["kind"] == "attack" for event in events))
        self.assertTrue(all(event["frame"] >= 0 for event in events))

    def test_profile_detector_settings_do_not_leak(self):
        first = self.service.command("profile/create", {"name": "First"})["activeProfile"]
        self.service.command("detection/config", {"reference": 442})
        self.service.command("profile/create", {"name": "Second"})
        self.assertEqual(self.service.detector.config["reference"], 440)
        self.service.command("profile/select", {"id": first})
        self.assertEqual(self.service.detector.config["reference"], 442)

    def test_practice_persists_and_restores_detector(self):
        self.service.command("profile/create", {"name": "Practice"})
        original = dict(self.service.detector.config)
        self.service.command("lab/settings", {"settings": {"mode": "free", "click": False}})
        state = self.service.command("practice/start", {})
        self.tone()
        self.service.command("practice/hint", {"id": state["practice"]["id"]})
        self.service.command("practice/stop", {"id": state["practice"]["id"]})
        self.assertEqual(self.service.detector.config, original)
        progress = self.service.store["profiles"][0]["progress"]
        self.assertEqual(progress["practiceTotals"]["sessions"], 1)
        self.assertEqual(progress["practiceSessions"][0]["hints"], 1)
        saved = service_module.json.loads(self.service.profile_file.read_text())
        self.assertEqual(saved["profiles"][0]["progress"]["practiceTotals"]["sessions"], 1)

    def test_practice_rejects_setup_and_stale_stop(self):
        self.service.command("profile/create", {"name": "Practice"})
        self.service.command("practice/start", {})
        for command, payload in (("setup/start", {}), ("lab/settings", {"settings": {"root": 2}}),
                                 ("practice/stop", {"id": "stale"})):
            with self.subTest(command=command), self.assertRaises(ValueError):
                self.service.command(command, payload)
        self.assertTrue(self.service.practice.active)

    def test_simulated_practice_is_never_saved(self):
        self.service.command("profile/create", {"name": "Preview practice"})
        self.service.command("simulate", {"enabled": True})
        state = self.service.command("practice/start", {})
        self.service.command("practice/stop", {"id": state["practice"]["id"]})
        self.assertNotIn("practiceTotals", self.service.store["profiles"][0]["progress"])

    def test_arcade_uses_shared_detection_and_separate_progress(self):
        self.service.command("profile/create", {"name": "Arcade player"})
        self.service.command("arcade/settings", {"settings": {"game": "noteHunt"}})
        original = dict(self.service.detector.config)
        state = self.service.command("arcade/start", {"seed": 3})
        self.assertEqual(state["practice"]["kind"], "arcade")
        self.tone()
        self.service.command("practice/stop", {"id": state["practice"]["id"]})
        progress = self.service.store["profiles"][0]["progress"]
        self.assertEqual(progress["arcadeTotals"]["sessions"], 1)
        self.assertNotIn("practiceTotals", progress)
        self.assertEqual(self.service.detector.config, original)
        self.assertFalse(self.service.practice.result["eligible"])

    def test_arcade_mutual_exclusion_and_stale_hint(self):
        self.service.command("profile/create", {"name": "Arcade player"})
        self.service.command("arcade/start", {})
        for command, payload in (("practice/start", {}), ("setup/start", {}), ("arcade/settings", {"settings": {"game": "bendPilot"}}),
                                 ("arcade/hint", {"id": "stale"})):
            with self.subTest(command=command), self.assertRaises(ValueError):
                self.service.command(command, payload)

    def test_training_mode_reuses_pitch_and_chroma_without_new_abi(self):
        self.service.detector.configure({"mode":"training"})
        reading = self.tone()
        self.assertTrue(reading["valid"])
        self.assertGreater(sum(reading["chord"]["chroma"]), .9)

    def test_harmony_persistence_review_and_detector_restoration(self):
        self.service.command("profile/create", {"name":"Harmony player"})
        original = dict(self.service.detector.config)
        self.service.command("harmony/settings", {"settings":{"family":"fingerAlternation","duration":0}})
        state = self.service.command("harmony/start", {})
        self.assertEqual(state["practice"]["kind"], "harmony")
        self.tone()
        self.service.command("practice/stop", {"id":state["practice"]["id"]})
        review = self.service.command("harmony/review", {"id":state["practice"]["id"],"ratings":{"clean":4,"relaxed":3,"muting":4}})
        self.assertEqual(review["review"]["method"], "self-assessed")
        progress = self.service.store["profiles"][0]["progress"]
        self.assertEqual(progress["harmonyTotals"]["sessions"], 1)
        self.assertNotIn("practiceTotals", progress)
        self.assertEqual(self.service.detector.config, original)

    def test_harmony_rejects_competing_work_and_another_players_review(self):
        self.service.command("profile/create", {"name":"First harmony"})
        state = self.service.command("harmony/start", {})
        for command in ("harmony/preview", "arcade/preview", "practice/start", "setup/start"):
            with self.subTest(command=command), self.assertRaises(ValueError): self.service.command(command, {})
        self.service.command("profile/create", {"name":"Other harmony"})
        with self.assertRaises(ValueError):
            self.service.command("harmony/review", {"id":state["practice"]["id"],"ratings":{"clean":5,"relaxed":5,"muting":5}})

    def test_rhythm_lifecycle_arms_only_matching_session_and_saves_separately(self):
        self.service.command("profile/create", {"name":"Rhythm player"})
        original=dict(self.service.detector.config)
        self.service.command("rhythm/settings", {"settings":{"family":"oddMeter","beats":7,"unit":8}})
        state=self.service.command("rhythm/start", {})
        self.assertEqual(state["practice"]["kind"],"rhythm")
        self.assertEqual(self.service.detector.config["mode"],"onset")
        with self.assertRaises(ValueError):self.service.command("rhythm/arm",{"id":"stale"})
        self.service.command("rhythm/arm",{"id":state["practice"]["id"]})
        with self.assertRaises(ValueError):self.service.command("rhythm/settings",{"settings":{"bpm":100}})
        self.service.process_audio([0.0]*256,48000,0,0,80,True,0,(7<<8)|8)
        self.assertTrue(self.service.practice.ready)
        self.service.command("practice/stop",{"id":state["practice"]["id"]})
        self.assertEqual(self.service.detector.config,original)
        progress=self.service.store["profiles"][0]["progress"]
        self.assertEqual(progress["rhythmTotals"]["sessions"],1)
        self.assertNotIn("practiceTotals",progress)

    def test_player_switch_saves_to_original_player(self):
        first = self.service.command("profile/create", {"name": "First practice"})["activeProfile"]
        self.service.command("practice/start", {})
        self.service.command("profile/create", {"name": "Second practice"})
        self.assertFalse(self.service.practice.active)
        first_profile = next(item for item in self.service.store["profiles"] if item["id"] == first)
        self.assertEqual(first_profile["progress"]["practiceTotals"]["sessions"], 1)
        self.assertNotIn("practiceTotals", self.service.store["profiles"][-1]["progress"])

    def test_simulated_results_do_not_enter_player_progress(self):
        self.service.command("profile/create", {"name": "Preview"})
        self.service.command("simulate", {"enabled": True})
        self.service.command("check/start", {"kind": "sustain"})
        self.service.checks.finish(True)
        self.service.housekeeping()
        self.assertEqual(self.service.store["profiles"][0]["progress"]["sessions"], [])

    def test_dropout_cancels_instead_of_scoring(self):
        self.service.command("profile/create", {"name": "Player"})
        self.service.command("check/start", {"kind": "sustain"})
        self.tone()
        self.tone(frame=48000)
        self.assertFalse(self.service.checks.result["completed"])

    def test_setup_cancel_restores_without_saving_temporary_values(self):
        self.service.command("profile/create", {"name": "Setup player"})
        before = self.service.profile_file.read_text(encoding="utf-8")
        started = self.service.command("setup/start", {"reference": 446, "label": "My guitar"})
        self.assertEqual(self.service.detector.config["reference"], 446)
        self.assertEqual(before, self.service.profile_file.read_text(encoding="utf-8"))
        with self.assertRaises(ValueError):
            self.service.command("setup/cancel", {"id": "expired"})
        self.service.command("setup/cancel", {"id": started["setup"]["id"]})
        self.assertEqual(self.service.detector.config["reference"], 440)
        self.assertEqual(before, self.service.profile_file.read_text(encoding="utf-8"))

    def test_setup_save_requires_review_and_persists_completion(self):
        self.service.command("profile/create", {"name": "Setup player"})
        started = self.service.command("setup/start", {"reference": 442})
        identifier = started["setup"]["id"]
        with self.assertRaises(ValueError):
            self.service.command("setup/finish", {"id": identifier})
        # Simulate accepted measurements; acoustic accuracy is covered separately.
        flow = self.service.setup
        flow.noise_finished({"ok": True, "noiseRms": .001, "suggestedGate": .0035})
        flow.levels = {"ok": True}
        flow.pitch = {"ok": True}
        self.service.command("setup/action", {"id": identifier, "action": "review"})
        result = self.service.command("setup/finish", {"id": identifier, "applyTiming": False})
        self.assertIsNone(result["setup"])
        self.assertFalse(result["setupOffer"])
        self.assertEqual(self.service.store["profiles"][0]["settings"]["detection"]["reference"], 442)

    def test_setup_gap_discards_proposed_settings(self):
        self.service.command("profile/create", {"name": "Setup player"})
        self.service.command("setup/start", {"reference": 446})
        self.tone()
        self.tone(frame=48000)
        self.assertIsNone(self.service.setup)
        self.assertEqual(self.service.detector.config["reference"], 440)

    def test_setup_is_optional_and_rejects_simulated_input(self):
        self.service.command("profile/create", {"name": "Setup player"})
        self.assertFalse(self.service.command("setup/dismiss", {})["setupOffer"])
        self.service.command("simulate", {"enabled": True})
        with self.assertRaises(ValueError):
            self.service.command("setup/start", {})

    def test_setup_without_input_does_not_wait_forever(self):
        self.service.command("profile/create", {"name": "Setup player"})
        self.service.command("setup/start", {"reference": 446})
        self.service.setup.begin("levels")
        self.service.setup.last_wall -= 2
        self.service.housekeeping()
        self.assertIsNone(self.service.setup)
        self.assertEqual(self.service.detector.config["reference"], 440)

    def test_setup_timing_suggestion_is_opt_in(self):
        self.service.command("profile/create", {"name": "Setup player"})
        self.service.command("detection/config", {"timingOffsetMs": 12})
        for apply_timing, expected in ((False, 12), (True, 30)):
            started = self.service.command("setup/start", {})
            identifier = started["setup"]["id"]
            flow = self.service.setup
            flow.noise_finished({"ok": True, "noiseRms": .001, "suggestedGate": .0035})
            flow.levels = {"ok": True}
            flow.pitch = {"ok": True}
            flow.timing_finished({"completed": True, "timingSamples": 12,
                                  "timingSpreadMs": 8, "suggestedOffsetMs": 30})
            self.service.command("setup/action", {"id": identifier, "action": "review"})
            self.service.command("setup/finish", {"id": identifier, "applyTiming": apply_timing})
            self.assertEqual(self.service.detector.config["timingOffsetMs"], expected)


if __name__ == "__main__":
    unittest.main()
