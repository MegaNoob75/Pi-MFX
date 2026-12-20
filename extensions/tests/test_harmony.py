#!/usr/bin/env python3
"""Maintainer-run Phase 5 checks; no device or installed player data touched."""
import importlib.util
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]/"pigts"
spec=importlib.util.spec_from_file_location("test_harmony_rules",ROOT/"harmony.py")
harmony=importlib.util.module_from_spec(spec);spec.loader.exec_module(harmony)


class CurriculumTests(unittest.TestCase):
    def plan(self,**patch):
        return harmony.plan(harmony.music.settings({"toFret":24}),harmony.settings({"repeats":1,**patch}))

    def test_every_pathway_has_a_bounded_original_study(self):
        covered=[family for families in harmony.PATHWAYS.values() for family in families]
        self.assertEqual(set(covered),set(harmony.FAMILIES));self.assertEqual(len(covered),len(set(covered)))
        for family in harmony.FAMILIES:
            with self.subTest(family=family):
                plan=self.plan(family=family)
                self.assertTrue(1<=len(plan["steps"])<=256)
                for step in plan["steps"]:
                    self.assertTrue(step["accepts"]);self.assertIn(step["targetKind"],("note","chord","trajectory","vibrato"))

    def test_five_caged_shapes_are_major_in_standard_tuning(self):
        plan=self.plan(family="caged")
        self.assertEqual(len(plan["voicings"]),5)
        for unit in plan["voicings"]:self.assertEqual({c["midi"]%12 for c in unit["cells"]},{0,4,7})

    def test_caged_rejects_altered_tuning_with_guidance(self):
        config=harmony.music.settings({"courses":[[38],[45],[50],[55],[59],[64]]})
        with self.assertRaisesRegex(ValueError,"standard"):
            harmony.plan(config,harmony.settings({"family":"caged"}))

    def test_all_qualities_generate_chord_tone_voicings(self):
        for quality,(_,offsets) in harmony.QUALITIES.items():
            with self.subTest(quality=quality):
                plan=self.plan(family="buildChord",quality=quality,progression="one")
                for unit in plan["voicings"]:self.assertEqual({c["midi"]%12 for c in unit["cells"]},set(offsets))

    def test_inversions_have_the_expected_bass(self):
        plan=self.plan(family="inversions",repeats=3)
        self.assertEqual([min(c["midi"] for c in unit["cells"])%12 for unit in plan["voicings"]],[0,4,7])

    def test_major_ninth_inversion_uses_third_not_ninth(self):
        plan=self.plan(family="inversions",quality="maj9",repeats=1,inversion=1)
        self.assertEqual(min(c["midi"] for c in plan["voicings"][0]["cells"])%12,4)

    def test_triads_stay_on_selected_high_string_set(self):
        plan=self.plan(family="triads",position="high",quality="minor")
        for unit in plan["voicings"]:
            self.assertEqual(len(unit["cells"]),3)
            self.assertTrue(all(c["string"]>=3 for c in unit["cells"]))
            self.assertEqual({c["midi"]%12 for c in unit["cells"]},{0,3,7})

    def test_double_stop_minor_third_and_sixth(self):
        for interval,expected in (("thirds",{0,3}),("sixths",{0,8})):
            plan=self.plan(family="doubleStops",quality="minor",progression="one",doubleInterval=interval)
            self.assertEqual({c["midi"]%12 for c in plan["voicings"][0]["cells"]},expected)

    def test_fingerstyle_arpeggios_use_chord_pitches(self):
        plan=self.plan(family="fingerArpeggio",quality="major")
        self.assertTrue(all(step["midi"]%12 in {0,4,7} for step in plan["steps"]))

    def test_harmonic_touch_fret_is_not_treated_as_fretted_pitch(self):
        plan=self.plan(family="harmonics")
        for step in plan["steps"]:
            string=step["position"]["string"];touch=step["position"]["fret"]
            self.assertEqual(step["midi"]-plan["settings"]["courses"][string][0],{12:12,7:19,5:24}[touch])

    def test_custom_tuning_and_capo_are_used(self):
        config=harmony.music.settings({"courses":[[38],[45],[50],[55],[59],[64]],"capo":2,"toFret":20})
        plan=harmony.plan(config,harmony.settings({"family":"triads","repeats":1}))
        for step in plan["steps"]:
            p=step["position"];self.assertEqual(step["midi"],config["courses"][p["string"]][0]+2+p["fret"])

    def test_bad_settings_and_impossible_ranges_are_rejected(self):
        for patch in ({"family":"missing"},{"verification":"perfect physical strings"},{"holdMs":True},{"vibratoWidth":100}):
            with self.subTest(patch=patch),self.assertRaises(ValueError):harmony.settings(patch)
        with self.assertRaises(ValueError):
            harmony.plan(harmony.music.settings({"strings":[0],"fromFret":1,"toFret":2}),harmony.settings({"family":"tapping"}))

    def test_strummed_chord_mode_is_wait_and_has_expected_classes(self):
        plan=self.plan(family="chordChanges",verification="strum",mode="timed")
        self.assertEqual(plan["settings"]["mode"],"wait")
        self.assertTrue(all(s["targetKind"]=="chord" and s["chordNotes"] for s in plan["steps"]))


class EvidenceTests(unittest.TestCase):
    def test_held_chord_display_cannot_award_a_target(self):
        session=self.session(verification="strum",progression="one")
        pcs=sorted({n%12 for n in session.target()["chordNotes"]})
        for frame in range(0,30000,480):
            reading={"valid":False,"rms":.1,"events":[{"kind":"attack","id":1,"frame":0}] if frame==0 else [],
                     "chord":{"frame":frame+480,"windowMs":360,"chroma":[0]*12,"identification":{"resolved":False,"tonesStable":False}},
                     "display":{"chord":{"resolved":True,"tonesStable":True,"pitchClasses":pcs},"held":True}}
            session.feed(reading,frame,480,48000,frame,80,False,.0025)
        self.assertEqual(session.correct,0)
    def session(self,**patch):
        lesson=harmony.plan(harmony.music.settings({"toFret":24}),harmony.settings({"repeats":1,"duration":0,**patch}))
        return harmony.Session(lesson,"player",False,{"reference":440})

    def feed(self,session,frame,midi=None,chroma=None,attack=None,confidence=.8,identity=None):
        events=[{"kind":"attack","id":attack,"frame":frame}] if attack is not None else []
        reading={"valid":midi is not None,"noteActive":midi is not None,"midiFloat":midi or 0,"midi":round(midi or 0),"rms":.1 if midi is not None or chroma else 0,
                 "confidence":confidence,"chord":{"chroma":chroma or [0]*12,"identification":identity,"frame":frame+480,"windowMs":360},"events":events,"windowMs":40}
        session.feed(reading,frame,480,48000,frame,80,True,.0025)

    def test_chord_evidence_needs_fresh_attack_and_stable_coverage(self):
        session=self.session(verification="strum",progression="one",repeats=2)
        pcs={n%12 for n in session.target()["chordNotes"]};chroma=[.9/len(pcs) if pc in pcs else .1/(12-len(pcs)) for pc in range(12)]
        for frame in range(0,30000,480):self.feed(session,frame,chroma=chroma,attack=1 if frame==0 else None,identity={"stable":True,"tonesStable":True,"resolved":True,"status":"identified","pitchClasses":sorted(pcs)})
        self.assertEqual(session.correct,1)
        for frame in range(30000,60000,480):self.feed(session,frame,chroma=chroma)
        self.assertEqual(session.correct,1)

    def test_equivalent_names_verify_requested_chord_without_disambiguation(self):
        session=self.session(verification="strum",progression="one")
        pcs=sorted({n%12 for n in session.target()["chordNotes"]})
        chroma=[1/len(pcs) if pc in pcs else 0 for pc in range(12)]
        identity={"status":"ambiguous","resolved":True,"tonesStable":True,"pitchClasses":pcs,"name":None}
        for frame in range(0,30000,480):
            self.feed(session,frame,chroma=chroma,attack=1 if frame==0 else None,identity=identity)
        self.assertEqual(session.correct,1)

    def test_single_periodic_note_cannot_claim_a_chord(self):
        session=self.session(verification="strum",progression="one")
        pcs={n%12 for n in session.target()["chordNotes"]};chroma=[1/len(pcs) if pc in pcs else 0 for pc in range(12)]
        for frame in range(0,30000,480):self.feed(session,frame,48,chroma,1 if frame==0 else None,confidence=1)
        self.assertEqual(session.correct,0);self.assertTrue(session.slot_uncertain)

    def test_repeated_strums_do_not_keep_resetting_target_settle(self):
        session=self.session(verification="strum",progression="one",quality="power",family="powerChords")
        pcs=sorted({n%12 for n in session.target()["chordNotes"]})
        identity={"resolved":True,"tonesStable":True,"pitchClasses":pcs}
        for frame in range(0,30000,480):
            self.feed(session,frame,session.plan["steps"][0]["midi"],chroma=[1/len(pcs) if pc in pcs else 0 for pc in range(12)],attack=frame if frame%4800==0 else None,confidence=1,identity=identity)
        self.assertEqual(session.correct,1)

    def test_old_window_cannot_score_new_target_even_with_stable_identity(self):
        session=self.session(verification="strum",progression="one")
        target=session.target();pcs=sorted({n%12 for n in target["chordNotes"]})
        for frame in range(0,30000,480):
            reading={"rms":.1,"valid":False,"events":[{"kind":"attack","id":1,"frame":0}] if frame==0 else [],
                     "chord":{"frame":1000,"windowMs":360,"chroma":[1/len(pcs) if pc in pcs else 0 for pc in range(12)],"identification":{"resolved":True,"tonesStable":True,"pitchClasses":pcs}}}
            session.feed(reading,frame,480,48000,frame,80,False,.0025)
        self.assertEqual(session.correct,0)

    def test_expected_only_chroma_never_confirms_a_strummed_chord(self):
        session=self.session(verification="strum",progression="one")
        pcs={n%12 for n in session.target()["chordNotes"]}
        chroma=[1/len(pcs) if pc in pcs else 0 for pc in range(12)]
        for frame in range(0,30000,480):
            self.feed(session,frame,chroma=chroma,attack=1 if frame==0 else None)
        self.assertEqual(session.correct,0)
        self.assertEqual(session.wrong,0)

    def test_wrong_identified_chord_is_reported_without_awarding_target(self):
        session=self.session(verification="strum",progression="one")
        pcs={n%12 for n in session.target()["chordNotes"]}
        wrong=sorted({(pc+1)%12 for pc in pcs})
        chroma=[1/len(pcs) if pc in pcs else 0 for pc in range(12)]
        for frame in range(0,30000,480):
            self.feed(session,frame,chroma=chroma,attack=1 if frame==0 else None,identity={"stable":True,"tonesStable":True,"resolved":True,"status":"identified","pitchClasses":wrong,"name":"Different chord"})
        self.assertEqual(session.correct,0)
        self.assertIn("Not matched yet",session.feedback)
        self.assertIn("Other tones:",session.feedback)

    def test_partial_spectrum_is_neutral_not_a_wrong_voicing(self):
        session=self.session(verification="strum",timeout=1,progression="one")
        chroma=[0]*12;chroma[0]=1
        for frame in range(0,60000,480):
            if not session.active:break
            self.feed(session,frame,chroma=chroma,attack=1 if frame==0 else None)
        self.assertEqual(session.ungraded,1);self.assertEqual(session.wrong,0)

    def test_silent_timeout_is_a_miss(self):
        session=self.session(verification="strum",timeout=1,progression="one")
        for frame in range(0,60000,480):
            if not session.active:break
            self.feed(session,frame)
        self.assertEqual(session.missed,1);self.assertEqual(session.ungraded,0)

    def test_partial_arpeggio_does_not_count_as_verified_voicing(self):
        session=self.session(progression="one")
        session._advance(0)
        while session.active:session.correct+=1;session._advance(0)
        self.assertEqual(session.result["verifiedVoicings"],0)

    def test_direct_bend_target_without_start_cannot_score(self):
        session=self.session(family="bends")
        for frame in range(0,48000,480):self.feed(session,frame,session.target()["midi"])
        self.assertEqual(session.correct,0)

    def test_vibrato_needs_alternating_cycles_and_centre(self):
        session=self.session(family="vibrato");session.plan["steps"]=session.plan["steps"][:1];base=session.target()["base"]
        for frame in range(0,9600,480):self.feed(session,frame,base)
        for i in range(16):
            if not session.active:break
            self.feed(session,9600+i*7200,base+(.25 if i%2==0 else -.25))
        self.assertEqual(session.correct,1)

    def test_records_are_idempotent_separate_and_simulation_is_excluded(self):
        session=self.session(progression="one")
        while session.active:session.correct+=1;session._advance(0)
        progress={"practiceTotals":{"sessions":3}}
        harmony.record(progress,session.result);harmony.record(progress,session.result)
        self.assertEqual(progress["harmonyTotals"]["sessions"],1);self.assertEqual(progress["practiceTotals"]["sessions"],3)
        result={**session.result,"id":"preview","simulated":True};harmony.record(progress,result)
        self.assertEqual(progress["harmonyTotals"]["sessions"],1)
        self.assertEqual(session.result["handTechnique"],"guided/self-assessed")


if __name__=="__main__":unittest.main()
