#!/usr/bin/env python3
"""Maintainer-run Phase 8 checks. No audio device or real profiles are used."""
import base64
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]/"pigts"
def module(name):
    spec=importlib.util.spec_from_file_location("phase8_"+name,ROOT/(name+".py"));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
listening=module("listening");coach=module("coach");backup=module("backup");arcade=module("arcade")

class ListeningTests(unittest.TestCase):
    def lesson(self,family="echo",seed=42):return listening.plan(listening.music.settings({}),listening.settings({"family":family}),seed)
    def test_every_family_has_bounded_original_model_and_cues(self):
        for family in listening.FAMILIES:
            with self.subTest(family=family):
                plan=self.lesson(family);self.assertTrue(plan["steps"]);self.assertLessEqual(len(plan["guide"]["cues"]),192)
                self.assertTrue(all(30<=c["frequency"]<=2500 for c in plan["guide"]["cues"]))
                self.assertEqual(plan,self.lesson(family))
    def test_listen_phase_never_scores_guitar_input(self):
        plan=self.lesson();s=listening.Ear(plan,"p",False,{"reference":440});s.arm();rate=48000;beat=rate*60/s.bpm
        reading={"valid":True,"noteActive":True,"rms":.1,"midiFloat":plan["steps"][0]["midi"],"events":[{"id":1,"kind":"attack","frame":0}]}
        s.feed(reading,0,480,rate,0,s.bpm,True,.0025,1028)
        for frame in range(480,int(9*beat),480):s.feed({**reading,"events":[{"id":frame,"kind":"attack","frame":frame}]},frame,480,rate,frame,s.bpm,True,.0025,1028)
        self.assertEqual(s.phase,"listen")
        self.assertEqual(s.correct,0)
    def test_identification_is_required_and_retries_are_separate(self):
        plan=self.lesson("interval");s=listening.Ear(plan,"p",False,{"reference":440});s.phase="reply"
        wrong=next(c for c in plan["listening"]["choices"] if c!=plan["listening"]["answer"])
        s.answer(wrong);self.assertEqual(s.choice_wrong,1);self.assertEqual(s.wrong,0)
        s.answer(plan["listening"]["answer"]);self.assertIsNotNone(s.choice)
        with self.assertRaises(ValueError):s.answer(wrong)
    def test_hints_and_simulation_prevent_clean_review_credit(self):
        plan=self.lesson("pitch");s=listening.Ear(plan,"p",False,{"reference":440});s.correct=1;s.hints=1;s.finish(True)
        progress={};listening.record(progress,s.result);review=next(iter(progress["listeningReview"].values()));self.assertFalse(review["clean"])
        listening.record(progress,s.result);self.assertEqual(progress["listeningTotals"]["sessions"],1)
        other={};listening.record(other,{**s.result,"simulated":True});self.assertEqual(other,{})
    def test_all_four_games_have_listening_clock_and_score_factory(self):
        for game in arcade.LISTENING_GAMES:
            plan=arcade.plan(arcade.music.settings({}),arcade.settings({"game":game}),42)
            s=arcade.session_class(plan)(plan,"p",False,{"reference":440})
            self.assertEqual(s.state()["kind"],"arcade");self.assertIn("rhythm",s.state());self.assertEqual(s.state()["arcade"]["score"],0)
    def test_replaying_preserves_answers_and_requires_clock_rearm(self):
        s=listening.Ear(self.lesson(),"p",False,{"reference":440});s.correct=1;s.index=1;s.armed=s.ready=True
        s.replay();self.assertEqual((s.correct,s.index,s.hints),(1,1,1));self.assertFalse(s.armed);self.assertFalse(s.ready)
    def test_journey_silent_landings_are_misses(self):
        plan=arcade.plan(arcade.music.settings({}),arcade.settings({"game":"chordToneJourney"}),42)
        s=arcade.session_class(plan)(plan,"p",False,{"reference":440});s.correct=12;s.finish(True)
        self.assertEqual(s.result["targetCount"],16);self.assertEqual(s.result["missed"],4);self.assertNotEqual(s.result["medal"],"gold")
    def test_new_game_combo_resets_on_wrong_but_not_uncertain_input(self):
        for game in [*arcade.REPERTOIRE_GAMES,*arcade.LISTENING_GAMES]:
            plan=arcade.plan(arcade.music.settings({}),arcade.settings({"game":game}),42)
            s=arcade.session_class(plan)(plan,"p",False,{"reference":440});s.combo=4
            s._feedback("uncertain","neutral");self.assertEqual(s.combo,4)
            s._feedback("wrong","retry");self.assertEqual(s.combo,0)
    def test_coach_explains_priority_and_respects_duration(self):
        for pathway in coach.PATHWAYS:
            workout=coach.workout({},pathway,5);self.assertEqual(sum(i["minutes"] for i in workout["items"]),5);self.assertEqual(len(workout["items"]),5)
            self.assertEqual(workout["items"][0]["page"],"practice");self.assertEqual(workout["items"][-1]["page"],"arcade")
            self.assertTrue(all(i["reason"] for i in workout["items"]))
        with self.assertRaises(ValueError):coach.workout({},"unknown",15)

class BackupTests(unittest.TestCase):
    def test_chunks_are_idempotent_and_bound_to_owner(self):
        with tempfile.TemporaryDirectory() as folder:
            transfer=backup.Transfer(Path(folder));raw=json.dumps({"schema":"pigts-backup-v1","store":{"schema":1,"profiles":[]},"scores":[]}).encode();token=transfer.begin({"size":len(raw)},"p")["id"]
            chunk={"id":token,"offset":0,"data":base64.b64encode(raw).decode()}
            transfer.chunk(chunk,"p");transfer.chunk(chunk,"p")
            with self.assertRaises(ValueError):transfer.content({"id":token},"other")
            profiles,scores=backup.validate(transfer.content({"id":token},"p"));self.assertEqual((profiles,scores),([],[]));transfer.clear(token)
    def test_bad_schema_depth_and_size_are_rejected(self):
        with self.assertRaises(ValueError):backup.validate({"schema":"other"})
        with tempfile.TemporaryDirectory() as folder:
            with self.assertRaises(ValueError):backup.Transfer(Path(folder)).begin({"size":backup.LIMIT+1},"p")
        p={"name":"X","settings":{"handedness":"broken"},"progress":{}}
        with self.assertRaises(ValueError):backup.validate({"schema":"pigts-backup-v1","store":{"schema":1,"profiles":[p]},"scores":[]})

if __name__=="__main__":unittest.main()
