#!/usr/bin/env python3
"""Pi-maintainer regression checks for Start-page audit fixes; no audio device."""
import copy
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]/"pigts"
def component(name):
    spec=importlib.util.spec_from_file_location("audit_"+name,ROOT/(name+".py"));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m

service=component("service");music=service.music_module;score=service.score_module;repertoire=service.repertoire_module
listening=service.listening_module;harmony=service.harmony_module;rhythm=service.rhythm_module

class FakeDetector:
    def __init__(self,**_):
        self.context=object();self.config=service.detection_module.configuration({});self.closed=False;self.reset()
    def configure(self,patch):self.config=service.detection_module.configuration(patch,self.config);return self.config
    def set_timbre(self,enabled):self.timbre_enabled=enabled
    def reset(self):self.latest={"valid":False,"noteActive":False,"events":[],"rms":0}
    def process(self,*_):return self.latest
    def diagnostics(self):return {"nativeAvailable":True,"error":""}
    def close(self):self.closed=True

class RuleRegressions(unittest.TestCase):
    def lesson(self,**options):
        return repertoire.plan(score.canonical(repertoire.original()),"a"*24,music.settings({}),repertoire.settings({"track":"guitar",**options}))
    def test_fractional_source_tempo_and_high_fixed_bpm(self):
        source=score.canonical(repertoire.original());source["tempos"]=[{"quarter":0,"bpm":133}]
        plan=repertoire.plan(source,"a"*24,music.settings({}),repertoire.settings({"track":"guitar","tempo":"source","speed":75,"mode":"timed"}))
        self.assertEqual(plan["rhythm"]["bpm"],99.75)
        self.assertEqual(self.lesson(bpm=240,mode="timed")["rhythm"]["bpm"],240)
    def test_new_guides_use_the_engine_seconds_field(self):
        for family in listening.FAMILIES:
            lesson=listening.plan(music.settings({}),listening.settings({"family":family}),42)
            for cue in lesson["guide"]["cues"]:
                self.assertIn("seconds",cue);self.assertNotIn("duration",cue);self.assertTrue(.005<=cue["seconds"]<=.5)
        self.assertTrue(all("seconds" in c for c in self.lesson(mode="timed",accompaniment="model")["guide"]["cues"]))
    def test_guide_tones_and_double_stops_generate_without_previous_voicing(self):
        for family in ("guideTones","doubleStops"):
            self.assertTrue(harmony.plan(music.settings({}),harmony.settings({"family":family,"repeats":1}))["steps"])
    def test_pitch_matching_does_not_require_a_whole_octave(self):
        config=music.settings({"strings":[0],"fromFret":0,"toFret":0})
        self.assertEqual(listening.plan(config,listening.settings({"family":"pitch"}))["steps"][0]["midi"],40)
    def test_strum_suggestions_use_one_fret_per_course(self):
        source=score.canonical(repertoire.original());source["tracks"][0]["events"][0]["notes"]=[{"midi":m,"duration":.5,"technique":""} for m in (55,59,62)]
        lesson=repertoire.plan(source,"a"*24,music.settings({}),repertoire.settings({"track":"guitar","poly":"strum"}))
        positions=lesson["steps"][0]["positions"];assigned={}
        for p in positions:
            if p["string"] in assigned:self.assertEqual(assigned[p["string"]],p["fret"])
            assigned[p["string"]]=p["fret"]
            self.assertIn(p["midi"],[n+lesson["settings"]["capo"]+p["fret"] for n in lesson["settings"]["courses"][p["string"]]])
    def test_normalized_simultaneous_events_are_one_chord(self):
        source=repertoire.original();first=copy.deepcopy(source["tracks"][0]["events"][0]);first["notes"][0]["midi"]=64;source["tracks"][0]["events"].append(first)
        result=score.canonical(source);self.assertEqual(len(result["tracks"][0]["events"][0]["notes"]),2)
    def test_bad_bar_timeline_is_rejected(self):
        for bars in ([{"quarter":0,"duration":4,"unit":3}],[{"quarter":0,"duration":4},{"quarter":8,"duration":4}],[{"quarter":0,"duration":1}]):
            source=repertoire.original();source["bars"]=bars
            with self.assertRaises(ValueError):score.canonical(source)
    def test_midi_all_notes_off_respects_sustain(self):
        events=b"\x00\x90\x3c\x64\x00\xb0\x40\x7f\x83\x60\xb0\x7b\x00\x83\x60\xb0\x40\x00\x00\xff\x2f\x00"
        data=b"MThd"+struct.pack(">IHHH",6,0,1,480)+b"MTrk"+struct.pack(">I",len(events))+events
        self.assertEqual(score.midi(data)["tracks"][0]["events"][0]["duration"],2)
    def test_compact_repertoire_state_excludes_import_reports(self):
        lesson=self.lesson();lesson["repertoire"]["warnings"]=["\u266f"*240]*64
        session=repertoire.Wait(lesson,"p",False,{"reference":440})
        self.assertNotIn("warnings",session.state()["repertoire"])
        self.assertIn("warnings",session.state(full=True)["repertoire"])
        self.assertLess(len(json.dumps(session.state()).encode()),12000)

class ServiceRegressions(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory();root=Path(self.temporary.name)
        with patch.object(service.detection_module,"Detector",FakeDetector):self.service=service.Service(root/"data",root/"runtime",simulated=True)
        self.service.command("profile/create",{"name":"Player one"})
    def tearDown(self):self.service.detector.close();self.temporary.cleanup()
    def test_snapshot_sequences_increase(self):
        self.assertLess(self.service.state()["snapshotSequence"],self.service.state()["snapshotSequence"])
    def test_free_practice_listens_for_notes_and_chords_across_open_string_range(self):
        self.service.command("lab/settings",{"settings":{"family":"scale","mode":"free","fromFret":12,"toFret":18}})
        self.service.command("practice/start",{})
        self.assertEqual(self.service.detector.config["mode"],"training")
        self.assertLess(self.service.detector.config["minimum"],82.41)
        self.service.command("practice/stop",{"id":self.service.practice.id})
    def test_theme_setting_is_independent_and_saved(self):
        before=copy.deepcopy(self.service.store)
        result=self.service.command("appearance/settings",{"theme":"Pi-MFX Purple"})
        self.assertEqual(result["appearance"]["theme"],"Pi-MFX Purple");self.assertEqual(self.service.store,before)
        self.assertEqual(json.loads(self.service.appearance_file.read_text())["theme"],"Pi-MFX Purple")
    def test_failed_theme_save_keeps_previous_choice(self):
        with patch.object(service,"save_json",side_effect=OSError("full")),self.assertRaises(OSError):self.service.command("appearance/settings",{"theme":"unsaved"})
        self.assertEqual(self.service.appearance["theme"],"")
    def test_guided_checkpoint_is_player_owned_and_rolls_back_on_failure(self):
        s=self.service;s.command("learning/checkpoint",{"stage":"recall","section":1})
        self.assertEqual(s.command("learning/guidance",{})["checkpoint"],{"stage":"recall","section":1})
        before=copy.deepcopy(s.store)
        with patch.object(service,"save_json",side_effect=OSError("full")),self.assertRaises(OSError):
            s.command("learning/checkpoint",{"stage":"route","section":0})
        self.assertEqual(s.store,before)
        owner=s.store["active"];s.command("profile/create",{"name":"Another player"})
        self.assertEqual(s.command("learning/guidance",{})["checkpoint"],{"stage":"chunk","section":0})
        with self.assertRaises(ValueError):s.command("learning/checkpoint",{"stage":"chunk","section":0,"profile":owner})

    def test_guided_run_keeps_metadata_in_saved_practice_history(self):
        s=self.service;s.command("learning/guided",{"stage":"chunk","section":0})
        s.practice.simulated=False;s.practice.correct=2;s.practice.finish(False,"Stopped by player");s.settle_practice()
        rows=s.command("learning/guidance",{})["runs"]
        self.assertEqual(len(rows),1);self.assertEqual(rows[0]["guided"]["stage"],"chunk")
        self.assertFalse(rows[0]["completed"]);self.assertEqual(rows[0]["correct"],2)

    def test_favourite_and_review_progress_remain_player_owned(self):
        s=self.service;s.command("learning/favorite",{"page":"practice","name":"My scale"})
        s.command("learning/reviewed",{"id":"pentatonic:connect","reviewed":True})
        catalog=s.command("learning/catalog",{});self.assertEqual(len(catalog["preferences"]["favorites"]),1)
        self.assertNotIn("learning",s.state()["profiles"][0]["settings"])
        s.command("profile/create",{"name":"Another player"})
        self.assertEqual(s.command("learning/catalog",{})["preferences"]["favorites"],[])
    def test_learning_save_failure_rolls_back(self):
        before=copy.deepcopy(self.service.store)
        with patch.object(service,"save_json",side_effect=OSError("full")),self.assertRaises(OSError):self.service.command("learning/favorite",{"page":"practice","name":"Not saved"})
        self.assertEqual(self.service.store,before)
    def test_trouble_drill_uses_core_session_with_exact_pitches(self):
        s=self.service;s.store["profiles"][0]["progress"]["practiceTotals"]={"byNote":{"60":{"correct":1,"wrong":2,"missed":0}}}
        result=s.command("learning/drill",{})
        self.assertEqual(result["practice"].get("kind","practice"),"practice")
        self.assertTrue(all(step["accepts"]==[60] for step in s.practice.plan["steps"]))
    def test_interactive_lesson_game_records_separately(self):
        s=self.service;s.command("studies/settings",{"settings":{"lesson":"alphabet","variant":"theory","mode":"game"}})
        result=s.command("studies/start",{});self.assertEqual(result["practice"]["kind"],"studies")
        target=s.practice.target();answer=target["question"]["answer"]
        result=s.command("studies/answer",{"id":s.practice.id,"index":target["index"],"answer":answer})
        self.assertEqual(result["practice"]["study"]["quizCorrect"],1)
        s.practice.simulated=False;s.stop_practice()
        progress=s.store["profiles"][0]["progress"]
        self.assertEqual(progress["studyGameTotals"]["sessions"],1);self.assertNotIn("studiesTotals",progress)
    def test_queued_command_cannot_change_another_player(self):
        owner=self.service.store["active"];self.service.command("profile/create",{"name":"Player two"})
        with self.assertRaisesRegex(ValueError,"player changed"):self.service.command("listening/settings",{"expectedProfile":owner,"settings":{"family":"echo"}})
        self.assertEqual(self.service.listening_config()["family"],"pitch")
    def test_failed_profile_save_rolls_back_memory(self):
        before=copy.deepcopy(self.service.store)
        with patch.object(service,"save_json",side_effect=OSError("full")),self.assertRaises(OSError):self.service.command("profile/create",{"name":"Not saved"})
        self.assertEqual(self.service.store,before)
    def test_failed_detector_save_does_not_change_live_settings(self):
        with patch.object(service,"save_json",side_effect=OSError("full")),self.assertRaises(OSError):self.service.configure({"reference":432})
        self.assertEqual(self.service.detector.config["reference"],440)
    def test_input_check_save_retries_without_duplicates(self):
        s=self.service;s.checks.result={"id":"check1","profile":s.store["active"],"simulated":False,"completed":True,"duration":8,"attacks":3,"kind":"repeated","inTargetPercent":90}
        with patch.object(service,"save_json",side_effect=OSError("full")):s.housekeeping()
        self.assertTrue(s.check_save_error);self.assertEqual(s.store["profiles"][0]["progress"]["sessions"],[])
        s.check_save_retry=0;s.housekeeping();s.housekeeping()
        self.assertEqual(len(s.store["profiles"][0]["progress"]["sessions"]),1);self.assertEqual(s.store["profiles"][0]["progress"]["inputChecks"]["attacks"],3)
    def test_improvisation_workout_opens_the_improvisation_page(self):
        result=self.service.command("coach/apply",{"pathway":"bluesRock","minutes":15,"id":"listening:motif"})
        self.assertEqual(result["route"],"improvisation");self.assertEqual(self.service.listening_config()["family"],"motif")
    def test_eof_shutdown_saves_an_active_session(self):
        s=self.service;s.command("practice/start",{});s.practice.correct=2;s.practice.simulated=False
        class Poll:
            def __enter__(self):return self
            def __exit__(self,*_):pass
            def register(self,*_):pass
            def select(self,*_):return [(SimpleNamespace(fileobj=sys.stdin),None)]
        with patch.object(service.signal,"signal"),patch.object(service.os,"set_blocking"),patch.object(service.os,"read",return_value=b""),patch.object(service.selectors,"DefaultSelector",Poll):s.run()
        stored=json.loads(s.profile_file.read_text());self.assertEqual(stored["profiles"][0]["progress"]["practiceTotals"]["correct"],2);self.assertTrue(s.detector.closed)

if __name__=="__main__":unittest.main()
