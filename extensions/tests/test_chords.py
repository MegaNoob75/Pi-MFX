"""Original chord decision regressions. Spectral fixtures are not guitar recordings."""
import importlib.util
import math
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("chord_rules", Path(__file__).resolve().parents[1]/"pigts/chords.py")
chords = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chords)


def spectrum(notes, harmonics=False):
    values = [0.0]*chords.NOTE_COUNT
    for note in notes:
        for harmonic in range(1, 9 if harmonics else 2):
            midi = round(note+12*math.log2(harmonic))
            index = midi-chords.FIRST_MIDI
            if 0 <= index < len(values):
                values[index] += 1/harmonic**1.4
    return values


class ChordIdentityTests(unittest.TestCase):
    def test_supported_qualities_in_all_keys_include_correct_name(self):
        for root in range(12):
            for quality, intervals in chords.QUALITIES.items():
                with self.subTest(root=root,quality=quality):
                    result = chords.identify(spectrum([48+root+n for n in intervals]),window_ms=400)
                    self.assertIn(chords.NAMES[root]+quality,[c["name"] for c in result["alternatives"]])

    def test_wrong_quality_is_identified_independently(self):
        major = chords.identify(spectrum([48,52,55]),window_ms=400)
        minor = chords.identify(spectrum([48,51,55]),window_ms=400)
        self.assertEqual(major["name"],"C")
        self.assertEqual(minor["name"],"Cm")

    def test_octave_doublings_do_not_change_chord_name(self):
        result = chords.identify(spectrum([48,52,55,60,64,67]),window_ms=400)
        self.assertEqual(result["name"],"C")

    def test_single_note_harmonics_are_not_a_chord(self):
        for midi in range(40,77):
            with self.subTest(midi=midi):
                result = chords.identify(spectrum([midi],True),window_ms=400)
                self.assertEqual(result["status"],"unclear")
                self.assertIsNone(result["name"])

    def test_extra_quiet_adjacent_note_cannot_be_discarded_to_claim_clean_chord(self):
        values=spectrum([48,52,55]); values[49-chords.FIRST_MIDI]=.3
        self.assertEqual(chords.identify(values,window_ms=400)["status"],"unclear")

    def test_genuine_equivalent_chords_remain_ambiguous(self):
        result = chords.identify(spectrum([48,52,55,57]),window_ms=400)
        self.assertEqual(result["status"],"ambiguous")
        self.assertIsNone(result["name"])
        names = {c["name"] for c in result["alternatives"]}
        self.assertTrue({"C6","Am7"}.issubset(names))

    def test_silence_noise_invalid_data_and_insufficient_resolution_abstain(self):
        for values in ([0.0]*84,[1.0]*84,[float("nan")]*84,[-1.0]*84,[True]*84,[]):
            self.assertEqual(chords.identify(values)["status"],"unclear")
        self.assertEqual(chords.identify(spectrum([28,32,35]),window_ms=80)["status"],"unclear")

    def test_repeated_same_spectrum_does_not_fake_confirmation(self):
        tracker=chords.Tracker(); values=spectrum([48,52,55])
        for _ in range(20):
            result=tracker.update(values,1000,1100,48000,400,440,True)
        self.assertEqual(result["status"],"candidate")
        tracker.update(values,5000,5100,48000,400,440,True)
        self.assertEqual(tracker.update(values,9000,9100,48000,400,440,True)["status"],"identified")

    def test_target_verification_accepts_equivalent_names_without_choosing_one(self):
        tracker=chords.Tracker()
        for frame in (20000,24000,28000):
            identity=tracker.update(spectrum([48,52,55,57]),frame,frame,48000,400,440,True)
        self.assertEqual(identity["status"],"ambiguous")
        self.assertTrue(chords.verify(identity,[48,52,55,57])["match"])
        self.assertTrue(chords.verify(identity,[45,48,52,55])["match"])
        self.assertFalse(chords.verify(identity,[48,51,55,57])["match"])

    def test_target_verification_does_not_need_a_dictionary_chord_name(self):
        tracker=chords.Tracker()
        for frame in (20000,24000,28000):
            identity=tracker.update(spectrum([48,50]),frame,frame,48000,400,440,True)
        self.assertEqual(identity["status"],"unclear")
        self.assertTrue(chords.verify(identity,[48,50])["match"])
        self.assertFalse(chords.verify(identity,[48,52,55])["match"])

    def test_target_verification_rejects_missing_extra_and_unstable_tones(self):
        for notes in ([48],[48,52],[48,51,55],[48,52,55,58]):
            tracker=chords.Tracker()
            for frame in (20000,24000,28000):
                identity=tracker.update(spectrum(notes),frame,frame,48000,400,440,True)
            self.assertFalse(chords.verify(identity,[48,52,55])["match"])
        tracker=chords.Tracker()
        identity=tracker.update(spectrum([48,52,55]),20000,20000,48000,400,440,True)
        self.assertFalse(chords.verify(identity,[48,52,55])["match"])

    def test_repeated_strum_does_not_restart_stable_spectral_tracking(self):
        tracker=chords.Tracker(); values=spectrum([48,52,55])
        for frame in (20000,24000,28000):
            tracker.update(values,frame,frame,48000,400,440,True)
        self.assertTrue(tracker.latest["stable"])
        result=tracker.update(values,32000,32000,48000,400,440,True,onset_frame=30000)
        self.assertEqual(result["status"],"identified")
        self.assertTrue(result["stable"])

    def test_new_chord_loses_stability_immediately_and_needs_fresh_frames(self):
        tracker=chords.Tracker()
        for frame in (20000,24000,28000):tracker.update(spectrum([48,52,55]),frame,frame,48000,360,440,True)
        changed=tracker.update(spectrum([48,51,55]),32000,32000,48000,360,440,True,onset_frame=31000)
        self.assertFalse(changed["tonesStable"])
        self.assertFalse(chords.verify(changed,[48,52,55])["match"])

    def test_silence_clipping_and_stale_evidence_clear_identification(self):
        values=spectrum([48,52,55])
        for audible,clipped,current in ((False,False,10000),(True,True,10000),(True,False,50000)):
            tracker=chords.Tracker()
            for frame in (1000,5000,9000):tracker.update(values,frame,frame,48000,400,440,True)
            self.assertEqual(tracker.latest["status"],"identified")
            result=tracker.update(values,9000,current,48000,400,440,audible,clipped)
            self.assertEqual(result["status"],"unclear")


if __name__ == "__main__": unittest.main()
