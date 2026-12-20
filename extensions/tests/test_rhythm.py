#!/usr/bin/env python3
"""Maintainer-run Phase 6 rules checks. No audio device or installed data touched."""
import importlib.util
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]/"pigts"
spec=importlib.util.spec_from_file_location("test_rhythm_rules",ROOT/"rhythm.py")
rhythm=importlib.util.module_from_spec(spec);spec.loader.exec_module(rhythm)


class PatternTests(unittest.TestCase):
    def plan(self,**patch):return rhythm.plan(rhythm.music.settings({}),rhythm.settings(patch))

    def test_all_seventeen_families_generate_bounded_monotonic_cells(self):
        for family in rhythm.FAMILIES:
            patch={"family":family}
            if family=="oddMeter":patch.update(beats=7,unit=8)
            with self.subTest(family=family):
                lesson=self.plan(**patch);positions=[s["quarter"] for s in lesson["steps"]]
                self.assertTrue(1<=len(positions)<=256);self.assertEqual(positions,sorted(set(positions)))
                self.assertTrue(all(s["durationQuarter"]>0 for s in lesson["steps"]))

    def test_switching_divisions_are_quarters_eighths_triplets_sixteenths(self):
        lesson=self.plan(family="subdivisionSwitch")
        self.assertEqual([sum(s["bar"]==b for s in lesson["steps"]) for b in range(1,5)],[4,8,12,16])

    def test_swing_and_shuffle_positions(self):
        swing=self.plan(family="swing",swing=66)["steps"]
        self.assertAlmostEqual(swing[1]["quarter"],.66);self.assertAlmostEqual(swing[2]["quarter"],1)
        shuffle=self.plan(family="shuffle")["steps"]
        self.assertEqual([s["kind"] for s in shuffle[:3]],["hit","rest","hit"])

    def test_odd_meter_bar_is_not_forced_to_four_quarters(self):
        lesson=self.plan(family="oddMeter",beats=7,unit=8)
        self.assertAlmostEqual(next(s["quarter"] for s in lesson["steps"] if s["bar"]==2),3.5)
        self.assertEqual([c["quarter"] for c in lesson["guide"]["cues"] if c["frequency"]==1760],[0,1.5,2.5])

    def test_initial_polyrhythms_have_correct_ratios(self):
        three=self.plan(family="polyrhythm",poly="3:2")["steps"]
        self.assertAlmostEqual(three[1]["quarter"],2/3)
        four=self.plan(family="polyrhythm",poly="4:3",beats=3,unit=4)["steps"]
        self.assertAlmostEqual(four[1]["quarter"],.75)
        with self.assertRaises(ValueError):self.plan(family="polyrhythm",poly="4:3",beats=4)

    def test_gap_cues_and_bass_are_silent_for_whole_gap_bars(self):
        lesson=self.plan(family="gap",beats=7,unit=8,bpm=240,accompaniment="bass")
        guide=lesson["guide"];self.assertEqual(guide["cycleQuarters"],7)
        for cue in guide["cues"]:
            self.assertLess(cue["quarter"],3.5)
            self.assertLessEqual(cue["quarter"]+cue["seconds"]*240/60,3.5)
        with self.assertRaises(ValueError):self.plan(family="gap",accompaniment="drums")

    def test_two_four_and_sparse_cues_are_engine_data(self):
        lesson=self.plan(family="twoFour")
        self.assertEqual([c["quarter"] for c in lesson["guide"]["cues"]],[1,3])
        sparse=self.plan(family="sparse",sparseEvery=4)
        self.assertEqual(sparse["guide"]["cycleQuarters"],16)
        self.assertEqual([c["quarter"] for c in sparse["guide"]["cues"]],[0])

    def test_listen_reply_has_model_only_in_listen_bar(self):
        lesson=self.plan(family="listenReply")
        self.assertTrue(all(s["kind"]=="listen" for s in lesson["steps"] if s["bar"]==1))
        self.assertTrue(all(c["quarter"]<4 for c in lesson["guide"]["cues"] if c["voice"]==1))
        with self.assertRaises(ValueError):self.plan(family="listenReply",bars=3)

    def test_accent_study_begins_with_reference_bar(self):
        lesson=self.plan(family="accents")
        self.assertFalse(any(s["accent"] for s in lesson["steps"] if s["bar"]==1))
        self.assertTrue(any(s["accent"] for s in lesson["steps"] if s["bar"]==2))

    def test_invalid_settings_and_excessive_pattern_are_rejected(self):
        for patch in ({"bpm":True},{"unit":5},{"hideGapCursor":"yes"},{"accompaniment":"anything"}):
            with self.subTest(patch=patch),self.assertRaises(ValueError):rhythm.settings(patch)
        with self.assertRaises(ValueError):self.plan(beats=12,bars=16,division=4)


class FrameScoringTests(unittest.TestCase):
    def session(self,offset=0,**patch):
        lesson=rhythm.plan(rhythm.music.settings({}),rhythm.settings({"bars":1,"division":1,**patch}))
        s=rhythm.Session(lesson,"player",False,{"reference":440,"timingOffsetMs":offset});s.arm()
        self.feed(s,0);self.assertTrue(s.ready)
        return s

    def feed(self,s,frame,event=None,rms=0,peak=.1,clipped=False,pitched=False,midi=None):
        frame=int(frame)
        while s.active and s.ready and s.previous_timeline<frame:
            at=s.previous_timeline;count=min(480,frame-at)
            quiet={"rms":0,"peak":0,"valid":False,"noteActive":False,"events":[]}
            s.feed(quiet,at,count,48000,at,s.options["bpm"],True,.0025,(s.options["beats"]<<8)|s.options["unit"])
        reading={"rms":rms,"peak":peak,"clipped":clipped,"valid":pitched,"noteActive":pitched,"midiFloat":s.plan["steps"][0]["midi"] if midi is None else midi,"events":[event] if event else []}
        s.feed(reading,frame,480,48000,frame,s.options["bpm"],True,.0025,(s.options["beats"]<<8)|s.options["unit"])

    def event(self,serial,frame,corrected=None):return {"kind":"attack","id":serial,"frame":frame,"correctedFrame":frame if corrected is None else corrected}

    def test_late_input_uses_corrected_onset_not_arrival_time(self):
        s=self.session(offset=60);start=int(s.origin)
        self.feed(s,start+2880,self.event(1,start+2880,start),rms=.1)
        self.feed(s,start+int(48000*60/80)+12000)
        self.assertEqual(s.correct,1);self.assertEqual(s.timing,[0])

    def test_negative_correction_can_match_first_target_during_count_in(self):
        s=self.session(offset=-100);start=int(s.origin)
        self.feed(s,start-4800,self.event(1,start-4800,start),rms=.1)
        self.feed(s,start+48000)
        self.assertEqual(s.correct,1)

    def test_duplicate_event_cannot_double_score(self):
        s=self.session();start=int(s.origin);event=self.event(1,start)
        self.feed(s,start,event,rms=.1);self.feed(s,start+480,event,rms=.1);self.feed(s,start+48000)
        self.assertEqual(s.correct,1);self.assertEqual(s.attacks,1);self.assertEqual(s.extra,0)

    def test_confident_wrong_pitch_is_a_retry(self):
        s=self.session(verification="pitch");start=int(s.origin);wrong=s.plan["steps"][0]["midi"]+1
        self.feed(s,start,self.event(1,start),rms=.1,pitched=True,midi=wrong)
        self.feed(s,start+3840,rms=.1,pitched=True,midi=wrong)
        self.feed(s,start+40000)
        self.assertEqual(s.wrong,1);self.assertEqual(s.ungraded,0)

    def test_confirmed_pitch_is_not_invalidated_by_its_decay(self):
        s=self.session(verification="pitch");start=int(s.origin)
        self.feed(s,start,self.event(1,start),rms=.1,pitched=False)
        self.feed(s,start+2880,rms=.1,pitched=True)
        self.feed(s,start+9600,rms=.1,pitched=False)
        self.feed(s,start+40000)
        self.assertEqual(s.correct,1);self.assertEqual(s.ungraded,0)

    def test_pitch_confirmation_can_resolve_initial_pitch_window_uncertainty(self):
        s=self.session(verification="pitch");start=int(s.origin)
        self.feed(s,start,self.event(1,start),rms=.1,pitched=False)
        self.feed(s,start+2880,rms=.1,pitched=True)
        self.feed(s,start+48000)
        self.assertEqual(s.correct,1);self.assertEqual(s.ungraded,0)

    def test_extra_attack_breaks_streak(self):
        s=self.session();start=int(s.origin)
        self.feed(s,start,self.event(1,start),rms=.1)
        self.feed(s,start+5000,self.event(2,start+5000),rms=.1)
        self.assertEqual(s.extra,1);self.assertEqual(s.wrong,1)

    def test_clipped_target_is_neutral(self):
        s=self.session();start=int(s.origin)
        self.feed(s,start,self.event(1,start),rms=1,clipped=True)
        self.feed(s,start+48000)
        self.assertEqual(s.ungraded,1);self.assertEqual(s.missed,0)

    def test_rest_counts_silence_and_rejects_ringing_tail(self):
        s=self.session(family="rests",division=2);start=int(s.origin);q=48000*60/80
        self.feed(s,start+int(.6*q),rms=.1)
        self.feed(s,start+int(.9*q),rms=.1)
        # Fixed-size input blocks represent envelope occupancy; force enough
        # audible frames in this rest to model a ringing tail between callbacks.
        s.slots[1]["sound"]=int(.4*q)
        self.feed(s,start+int(1.2*q))
        self.assertEqual(s.rest_errors,1)

    def test_listen_phase_never_awards_points(self):
        s=self.session(family="listenReply",bars=2);start=int(s.origin)
        for i in range(8):self.feed(s,start+i*18000,self.event(i+1,start+i*18000),rms=.1)
        self.feed(s,start+150000)
        self.assertEqual(s.correct,0);self.assertEqual(s.attacks,0)

    def test_relative_accent_needs_reference_level(self):
        s=self.session(family="accents",bars=2)
        idx=next(i for i,t in enumerate(s.plan["steps"]) if t["accent"])
        s.reference_peaks=[.1,.1,.1];s.normal_peak=.1
        s.slots[idx]["attack"]={"error":0,"raw":0,"pitch":True};s.slots[idx]["peak"]=.16
        s.close_slot(idx);self.assertEqual(s.accent_hits,1)
        s2=self.session(family="accents",bars=2);s2.require_accents=True
        s2.slots[idx]["attack"]={"error":0,"raw":0,"pitch":True};s2.slots[idx]["peak"]=.16
        s2.close_slot(idx);self.assertEqual(s2.ungraded,1);self.assertEqual(s2.correct,0)

    def test_release_length_uses_envelope_and_correction(self):
        s=self.session(family="lengths",offset=50);step=s.plan["steps"][0]
        s.slots[0]["attack"]={"error":0,"raw":int(s.origin)+2400,"pitch":True}
        s.slots[0]["release"]=s.origin+step["gateQuarter"]*48000*60/80+2400
        s.close_slot(0);self.assertEqual(s.length_hits,1)

    def test_meter_or_transport_change_interrupts(self):
        s=self.session();start=int(s.origin)
        self.feed(s,start)
        s.feed({"events":[]},start+480,480,48000,start+480,80,True,.0025,(7<<8)|8)
        self.assertFalse(s.active);self.assertFalse(s.result["completed"])

    def test_silent_gap_exposes_no_moving_cursor(self):
        s=self.session(family="gap",bars=4)
        s.phase="playing";s.current_quarter=4.1
        self.assertTrue(s.state()["rhythm"]["hideCursor"])

    def test_records_are_idempotent_separate_and_simulation_free(self):
        s=self.session();s.finish(False,"Input lost")
        data={"practiceTotals":{"sessions":8}};rhythm.record(data,s.result);rhythm.record(data,s.result)
        self.assertEqual(data["rhythmTotals"]["sessions"],1);self.assertEqual(data["practiceTotals"]["sessions"],8)
        rhythm.record(data,{**s.result,"id":"preview","simulated":True});self.assertEqual(data["rhythmTotals"]["sessions"],1)


if __name__=="__main__":unittest.main()
