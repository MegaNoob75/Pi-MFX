"""Portable original waveform checks using direct Fourier sums, not native Goertzel.

These deterministic generated tones exercise spectral-to-name behavior. They do
not replace compiled native tests or a labelled real-guitar recording corpus.
"""
import cmath
import importlib.util
import math
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location("waveform_chords",Path(__file__).resolve().parents[1]/"pigts/chords.py")
chords=importlib.util.module_from_spec(spec);spec.loader.exec_module(chords)


def spectrum_from_tones(notes, reference=440, rate=12000, seconds=.46):
    count=math.ceil(rate*seconds)
    samples=[0.0]*count
    for note in notes:
        frequency=reference*2**((note-69)/12)
        for harmonic in range(1,6):
            amplitude=.15/len(notes)/harmonic**1.4
            for i in range(count):
                samples[i]+=amplitude*math.sin(2*math.pi*frequency*harmonic*i/rate)
    samples=[sample*(.5-.5*math.cos(2*math.pi*i/(count-1))) for i,sample in enumerate(samples)]
    energies=[]
    for midi in range(chords.FIRST_MIDI,chords.FIRST_MIDI+chords.NOTE_COUNT):
        frequency=reference*2**((midi-69)/12)
        best=0
        for detune in (.994,1,1.006):
            rotation=cmath.exp(-2j*math.pi*frequency*detune/rate)
            phase=1+0j; value=0j
            for sample in samples:
                value+=sample*phase;phase*=rotation
            best=max(best,abs(value)/count)
        energies.append(best)
    return energies


class OriginalWaveformChecks(unittest.TestCase):
    def test_shorter_window_keeps_common_open_chords_and_rejects_single_string(self):
        for notes,name in (([48,52,55,60,64],"C"),([45,52,57,60,64],"Am"),([43,47,50,55,59,67],"G"),([50,57,62,66],"D"),([43,47,50,53],"G7")):
            result=chords.identify(spectrum_from_tones(notes,seconds=.36),window_ms=360)
            self.assertEqual(result["name"],name)
        self.assertEqual(chords.identify(spectrum_from_tones([40],seconds=.36),window_ms=360)["status"],"unclear")
    def test_generated_major_minor_and_seventh_chords(self):
        for notes,name in (([48,52,55],"C"),([48,51,55],"Cm"),([43,47,50,53],"G7"),([48,52,55,59],"Cmaj7")):
            with self.subTest(chord=name):
                result=chords.identify(spectrum_from_tones(notes),window_ms=460)
                self.assertEqual(result["status"],"candidate")
                self.assertEqual(result["name"],name)

    def test_harmonic_rich_single_string_is_not_named_as_chord(self):
        result=chords.identify(spectrum_from_tones([40]),window_ms=460)
        self.assertEqual(result["status"],"unclear")
        self.assertIsNone(result["name"])

    def test_generated_chord_targets_reject_wrong_quality_and_single_notes(self):
        for notes,target,expected in (([48,52,55],[48,52,55],True),
                                     ([48,51,55],[48,52,55],False),
                                     ([40],[40,44,47],False)):
            with self.subTest(notes=notes):
                energies=spectrum_from_tones(notes)
                tracker=chords.Tracker()
                for frame in (24000,28000,32000):
                    identity=tracker.update(energies,frame,frame,48000,460,440,True)
                self.assertEqual(chords.verify(identity,target)["match"],expected)


if __name__=="__main__":unittest.main()
