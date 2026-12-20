"""Original calibration/classification checks; no real-guitar accuracy claim."""
import importlib.util
from pathlib import Path
from types import SimpleNamespace
import tempfile
import copy
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]/"pigts"
def load(name):
    spec=importlib.util.spec_from_file_location("instrument_test_"+name,ROOT/(name+".py"));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
instrument=load("instrument");chords=load("chords");service=load("service")

def model():
    return {"schema":1,"tuning":[59,64],"reference":440,"margin":.12,"chordThreshold":.12,"chords":[],
            "strings":[{"string":2,"midi":64,"features":[.2,.6,.1,.1,0,0,0,0]},
                       {"string":1,"midi":64,"features":[.7,.1,.1,.1,0,0,0,0]}]}

class InstrumentTests(unittest.TestCase):
    def reading(self,features,frame=20000):
        return {"valid":True,"noteActive":True,"midi":64,"midiFloat":64,"frame":frame,"sampleRate":48000,"rms":.1,
                "positions":[{"string":1,"fret":0},{"string":2,"fret":5}],"events":[],
                "timbre":{"frame":frame,"midi":64,"harmonics":features}}
    def test_distinct_examples_choose_string_only_after_fresh_consistency(self):
        tracker=instrument.StringTracker();m=model()
        for frame in (20000,23000):self.assertFalse(tracker.update(m,self.reading(m["strings"][0]["features"],frame))["certain"])
        result=tracker.update(m,self.reading(m["strings"][0]["features"],26000))
        self.assertTrue(result["certain"]);self.assertEqual((result["string"],result["fret"]),(2,5))
    def test_identical_strings_unknown_candidate_stale_and_wrong_pitch_abstain(self):
        m=model();m["strings"][1]["features"]=m["strings"][0]["features"]
        tracker=instrument.StringTracker()
        for frame in (20000,23000,26000):self.assertFalse(tracker.update(m,self.reading(m["strings"][0]["features"],frame))["certain"])
        for change in ("missing","stale","pitch","clip"):
            m=model();r=self.reading(m["strings"][0]["features"])
            if change=="missing":m["strings"].pop()
            if change=="stale":r["timbre"]["frame"]=1
            if change=="pitch":r["timbre"]["midi"]=65
            if change=="clip":r["clipped"]=True
            self.assertFalse(instrument.StringTracker().update(m,r)["certain"])
    def test_invalid_models_and_changed_tuning_are_rejected(self):
        self.assertTrue(instrument.valid(model()))
        self.assertIsNone(instrument.vector([1e308]*8,8))
        malformed=model();malformed["strings"][0]["string"]=3;self.assertFalse(instrument.valid(malformed))
        for key in ("reference","margin","chordThreshold"):
            m=model();m[key]=float("nan");self.assertFalse(instrument.valid(m))
        self.assertFalse(instrument.compatible(model(),[58,64],440))
    def test_capture_requires_distinct_attacks_and_holds_out_fourth(self):
        session=instrument.Walkthrough("p",[64],440,0,"strings",[]);session.arm()
        features=[.7,.1,.1,.1,0,0,0,0];raw=SimpleNamespace()
        for i in range(4):
            attack=i*24000;frame=attack+9000;r=self.reading(features,frame)
            r["events"]=[{"kind":"attack","frame":attack}]
            session.feed(r,raw,chords)
            for repeat in range(5):session.feed(r,raw,chords)
            self.assertEqual(len(session.examples),3 if i==3 else 0)
        self.assertEqual(len(session.holdouts),1);self.assertTrue(session.state()["complete"])
        saved,report=session.build();self.assertTrue(instrument.valid(saved));self.assertEqual(report["checked"],1)
    def test_wrong_pitch_or_clipped_capture_never_labels_an_example(self):
        session=instrument.Walkthrough("p",[64],440,0,"strings",[]);session.arm()
        for clipped in (False,True):
            r=self.reading([1,0,0,0,0,0,0,0]);r["midiFloat"]=63;r["clipped"]=clipped;r["events"]=[{"kind":"attack","frame":0}]
            session.feed(r,SimpleNamespace(),chords)
        self.assertFalse(session.collected)

    def test_next_target_runs_automatically_but_waits_for_quiet_and_fresh_attack(self):
        session=instrument.Walkthrough("p",[64],440,5,"strings",[]);session.arm()
        features=[.7,.1,.1,.1,0,0,0,0]
        for i in range(4):
            r=self.reading(features,i*24000+9000);r["events"]=[{"kind":"attack","frame":i*24000}]
            session.feed(r,SimpleNamespace(),chords)
        self.assertEqual(session.index,1);self.assertTrue(session.armed)
        r=self.reading(features,180000);r.update(midi=69,midiFloat=69);r["timbre"]["midi"]=69;r["events"]=[{"kind":"attack","frame":72000}]
        session.feed(r,SimpleNamespace(),chords);self.assertFalse(session.collected)
        for frame in range(180480,193000,480):
            r=self.reading(features,frame);r.update(rms=0,valid=False)
            session.feed(r,SimpleNamespace(),chords)
        r=self.reading(features,209000);r.update(midi=69,midiFloat=69);r["timbre"]["midi"]=69;r["events"]=[{"kind":"attack","frame":200000}]
        session.feed(r,SimpleNamespace(),chords)
        self.assertEqual(len(session.collected),1)

    def test_pause_and_resume_keep_partial_capture(self):
        session=instrument.Walkthrough("p",[64],440,0,"strings",[]);session.arm()
        r=self.reading([.7,.1,.1,.1,0,0,0,0]);r["events"]=[{"kind":"attack","frame":0}]
        session.feed(r,SimpleNamespace(),chords);session.pause()
        r=self.reading([.7,.1,.1,.1,0,0,0,0],40000);r["events"]=[{"kind":"attack","frame":30000}]
        session.feed(r,SimpleNamespace(),chords);self.assertEqual(len(session.collected),1)
        session.arm(40000,48000);self.assertEqual(len(session.collected),1);self.assertTrue(session.need_quiet)

    def test_additional_training_covers_new_pitches_and_retains_prior_data(self):
        previous=model();original=copy.deepcopy(previous)
        session=instrument.Walkthrough("p",previous["tuning"],440,24,"strings",[],previous=previous)
        self.assertEqual({t["fret"] for t in session.targets},{2,7,10})
        session.examples=[{"kind":"string","string":1,"midi":66,"features":[.6,.2,.1,.1,0,0,0,0]}]
        session.holdouts=[{"kind":"string","string":1,"midi":66,"features":[.61,.19,.1,.1,0,0,0,0]}]
        saved,_=session.build()
        self.assertEqual(previous,original)
        self.assertTrue({64,66}.issubset({r["midi"] for r in saved["strings"]}))
        self.assertEqual(saved["trainingSessions"],2)
        self.assertFalse(any(r["features"]==session.holdouts[0]["features"] for r in saved["strings"]))
        self.assertIn(2,instrument.summary(saved)["coverage"][0]["frets"])

    def test_repeat_training_compacts_duplicates_and_keeps_diverse_examples(self):
        rows=[{"kind":"string","string":1,"midi":64,"features":[a/100,1-a/100,0,0,0,0,0,0]} for a in range(10,91)]
        kept=instrument.retain(rows*3,"string",1800)
        self.assertLessEqual(len(kept),6)
        self.assertGreater(max(instrument.distance(a["features"],b["features"]) for a in kept for b in kept),.4)
    def test_chord_examples_can_adjust_bounded_sensitivity_without_target_leakage(self):
        session=instrument.Walkthrough("p",[40,45,50,55,59,64],440,24,"chords",[{"notes":[48,52,55],"name":"C","positions":[]}]);session.arm()
        energies=[0.0]*84
        for midi in (48,55):energies[midi-12]=1
        energies[52-12]=.1
        for i in range(4):
            attack=i*48000;frame=attack+24000;r=self.reading([1,0,0,0,0,0,0,0],frame);r["events"]=[{"kind":"attack","frame":attack}]
            session.feed(r,SimpleNamespace(chordFrame=frame,chordWindowMs=460,noteEnergy=energies),chords)
        saved,_=session.build();self.assertTrue(instrument.valid(saved));self.assertAlmostEqual(saved["chordThreshold"],.07)
        self.assertFalse(chords.verify(chords.identify([0.0]*84,threshold=.07),[48,52,55])["match"])

class DisplayHoldTests(unittest.TestCase):
    def reading(self,frame=10000,attack=1,rms=.2):
        return {"frame":frame,"sampleRate":48000,"onsetCount":attack,"rms":rms,"valid":True,"note":"E4","midi":64,"midiFloat":64,"confidence":.95,
                "stringDetection":{"certain":True,"string":1,"fret":0,"tuning":[40,45,50,55,59,64]},"chord":{"identification":{}}}
    def test_fading_uncertainty_keeps_accepted_note_and_string_without_mutating_input(self):
        hold=instrument.DisplayHold();hold.update(self.reading(),.0025)
        fading=self.reading(20000,rms=.01);fading.update(valid=False,stringDetection={"certain":False})
        before=copy.deepcopy(fading);shown=hold.update(fading,.0025)
        self.assertEqual(shown["note"]["note"],"E4");self.assertEqual(shown["string"]["string"],1)
        self.assertTrue(shown["held"]);self.assertEqual(fading,before)
    def test_decay_does_not_relabel_chord_or_string(self):
        hold=instrument.DisplayHold();initial=self.reading()
        initial["chord"]["identification"]={"resolved":True,"tonesStable":True,"stable":True,"name":"C","pitchClasses":[0,4,7]}
        hold.update(initial,.0025)
        fading=self.reading(20000,rms=.01);fading["stringDetection"]["string"]=2
        fading["chord"]["identification"]={"resolved":True,"tonesStable":True,"stable":True,"name":"C5","pitchClasses":[0,7]}
        shown=hold.update(fading,.0025)
        self.assertEqual(shown["chord"]["name"],"C");self.assertEqual(shown["string"]["string"],1)
        self.assertEqual(fading["chord"]["identification"]["name"],"C5","raw grading evidence must remain independent")
    def test_fading_octave_jump_is_held_but_new_attack_changes_note_immediately(self):
        hold=instrument.DisplayHold();hold.update(self.reading(),.0025)
        r=self.reading(20000,rms=.01);r.update(note="E5",midi=76,midiFloat=76)
        self.assertEqual(hold.update(r,.0025)["note"]["note"],"E4")
        r=self.reading(20500,attack=2,rms=.1);r.update(note="F4",midi=65,midiFloat=65,stringDetection={"certain":False})
        shown=hold.update(r,.0025);self.assertEqual(shown["note"]["note"],"F4");self.assertIsNone(shown["string"])
    def test_silence_and_clipping_clear_held_labels(self):
        hold=instrument.DisplayHold();hold.update(self.reading(),.0025)
        quiet=self.reading(15000,rms=0);quiet.update(valid=False,stringDetection={"certain":False})
        self.assertIsNotNone(hold.update(quiet,.0025)["note"])
        quiet["frame"]=28000;self.assertIsNone(hold.update(quiet,.0025)["note"])
        hold.update(self.reading(30000,attack=2),.0025)
        clipped=self.reading(31000,attack=2);clipped["clipped"]=True
        self.assertIsNone(hold.update(clipped,.0025)["note"])

class LifecycleTests(unittest.TestCase):
    def test_guided_start_uses_simple_shapes_and_restores_config_on_cancel(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);s=service.Service(root/"data",root/"run",True);s.command("profile/create",{"name":"Test"})
            s.simulated=False;s.detector.context=1
            configure=s.detector.configure
            def portable_config(patch):
                s.detector.context=None
                try:return configure(patch)
                finally:s.detector.context=1
            original=dict(s.detector.config)
            with patch.object(s.detector,"configure",side_effect=portable_config):
                state=s.command("instrument/start",{"mode":"both"})
                self.assertEqual(state["instrumentCalibration"]["total"],22)
                self.assertTrue(state["instrumentCalibration"]["armed"])
                self.assertEqual([t["name"] for t in s.instrument_calibration.targets[-4:]],["C","Am","G","D"])
                self.assertNotIn("instrument",state["profiles"][0]["settings"])
                s.command("instrument/cancel",{"id":s.instrument_calibration.id})
                self.assertEqual(s.detector.config,original)
            s.detector.context=None;s.detector.close()

    def test_saved_training_rotates_chords_and_replace_starts_fresh(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);s=service.Service(root/"data",root/"run",True);s.command("profile/create",{"name":"Test"})
            previous=model();previous["tuning"]=[40,45,50,55,59,64];previous["chords"]=[{"notes":[48,52,55],"features":[1]+[0]*83}]
            s.store["profiles"][0]["settings"]["instrument"]=previous
            s.simulated=False;s.detector.context=1;configure=s.detector.configure
            def portable_config(patch):
                s.detector.context=None
                try:return configure(patch)
                finally:s.detector.context=1
            with patch.object(s.detector,"configure",side_effect=portable_config):
                s.command("instrument/start",{"mode":"both","training":"add"})
                self.assertEqual([t["name"] for t in s.instrument_calibration.targets[-4:]],["E","Em","A","Dm"])
                s.command("instrument/cancel",{"id":s.instrument_calibration.id})
                s.command("instrument/start",{"mode":"both","training":"replace"})
                self.assertEqual([t["name"] for t in s.instrument_calibration.targets[-4:]],["C","Am","G","D"])
                self.assertIsNone(s.instrument_calibration.previous)
                s.command("instrument/cancel",{"id":s.instrument_calibration.id})
                self.assertEqual(s.store["profiles"][0]["settings"]["instrument"],previous)
            s.detector.context=None;s.detector.close()

    def test_cancel_restores_detector_and_saved_examples_never_change(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);s=service.Service(root/"data",root/"run",True)
            s.command("profile/create",{"name":"Test"})
            original=dict(s.detector.config)
            s.instrument_original=original;s.instrument_calibration=instrument.Walkthrough(s.store["active"],[64],440,0,"strings",[])
            with self.assertRaisesRegex(ValueError,"cancel guitar calibration"):
                s.command("profile/create",{"name":"Other"})
            s.command("instrument/cancel",{"id":s.instrument_calibration.id})
            self.assertIsNone(s.instrument_calibration);self.assertEqual(s.detector.config,original)
            self.assertNotIn("instrument",s.store["profiles"][0]["settings"])
            s.detector.close()
    def test_failed_save_keeps_capture_and_old_profile(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);s=service.Service(root/"data",root/"run",True);s.command("profile/create",{"name":"Test"})
            p=s.store["profiles"][0];p["settings"]["instrument"]=model()
            w=instrument.Walkthrough(p["id"],[59,64],440,0,"strings",[]);w.index=len(w.targets);w.examples=[{"kind":"string",**r} for r in model()["strings"]]
            s.instrument_calibration=w;s.instrument_original=dict(s.detector.config)
            with patch.object(service,"save_json",side_effect=OSError("disk full")):
                with self.assertRaises(OSError):s.command("instrument/save",{"id":w.id})
            self.assertIs(s.instrument_calibration,w);self.assertEqual(p["settings"]["instrument"],model())
            s.detector.close()

if __name__=="__main__":unittest.main()
