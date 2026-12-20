"""Maintainer-run interactive curriculum regressions. No physical audio device."""
import importlib.util
import json
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location("test_interactive_studies",Path(__file__).resolve().parents[1]/"pigts/studies.py")
studies=importlib.util.module_from_spec(spec);spec.loader.exec_module(studies)


class Generators(unittest.TestCase):
    def test_every_module_and_approach_has_playable_work(self):
        self.assertEqual(len(studies.CATALOG),34)
        for ident in studies.CATALOG:
            for variant in ("guided","listen","theory","challenge"):
                with self.subTest(lesson=ident,variant=variant):
                    lesson=studies.plan(studies.music.settings({}),studies.settings({"lesson":ident,"variant":variant,"seed":7}))
                    self.assertTrue(0<len(lesson["steps"])<=256)
                    self.assertTrue(all(s["accepts"] for s in lesson["steps"]))
                    for step in lesson["steps"]:
                        question=step.get("question")
                        if question:self.assertIn(question["answer"],question["choices"]);self.assertGreaterEqual(len(question["choices"]),2)
                    session=studies.session_class(lesson)(lesson,"player",False,{"reference":440})
                    self.assertLess(len(json.dumps(session.state()).encode()),12000)

    def test_game_and_practice_comparisons_are_separate(self):
        config=studies.music.settings({})
        practice=studies.plan(config,studies.settings({"mode":"practice"}))
        game=studies.plan(config,studies.settings({"mode":"game"}))
        self.assertNotEqual(practice["id"],game["id"])

    def test_seed_is_deterministic_and_repetitions_bounded(self):
        config=studies.music.settings({});options=studies.settings({"lesson":"alphabet","seed":123})
        self.assertEqual(studies.plan(config,options),studies.plan(config,options))
        with self.assertRaises(ValueError):studies.plan(config,studies.settings({"lesson":"performance","rounds":4}))


class Scoring(unittest.TestCase):
    def session(self,lesson="alphabet",mode="practice"):
        plan=studies.plan(studies.music.settings({}),studies.settings({"lesson":lesson,"mode":mode}));return studies.Wait(plan,"player",False,{"reference":440})

    def feed(self,s,frame,midi,rms=.1,clipped=False,attack=False):
        read={"valid":midi is not None,"noteActive":midi is not None,"midiFloat":midi or 0,"midi":midi or 0,"rms":rms,"clipped":clipped,"windowMs":40,"events":[{"kind":"attack","id":frame+1,"frame":frame}] if attack else []}
        s.feed(read,frame,480,48000,frame,60,False,.0025)

    def test_choice_gate_and_stale_answer(self):
        s=self.session();target=s.target();midi=target["midi"]
        for frame in range(0,24000,480):self.feed(s,frame,midi,attack=frame==0)
        self.assertEqual(s.correct,0)
        answer=target["question"]["answer"];s.answer(0,answer)
        with self.assertRaises(ValueError):s.answer(0,answer)
        for frame in range(24000,36000,480):self.feed(s,frame,midi,attack=frame==24000)
        self.assertEqual(s.correct,1)

    def test_clear_note_then_silence_is_required(self):
        s=self.session("cleanNotes");s.answer(0,s.target()["question"]["answer"]);midi=s.target()["midi"]
        for frame in range(0,24000,480):self.feed(s,frame,midi,attack=frame==0)
        self.assertEqual(s.correct,1)
        for frame in range(24000,36000,480):self.feed(s,frame,None,rms=0,clipped=True)
        self.assertEqual(s.correct,1)
        for frame in range(36000,60000,480):self.feed(s,frame,None,rms=0)
        self.assertEqual(s.correct,2)

    def test_modes_record_idempotently_and_exclude_simulation(self):
        progress={}
        for mode,namespace in (("practice","studies"),("game","studyGame")):
            s=self.session(mode=mode);s.finish(False,"test interruption");studies.record(progress,s.result);studies.record(progress,s.result)
            self.assertEqual(len(progress[namespace+"Sessions"]),1)
            s.result={**s.result,"id":"simulated","simulated":True};studies.record(progress,s.result)
            self.assertEqual(len(progress[namespace+"Sessions"]),1)


if __name__=="__main__":unittest.main()
