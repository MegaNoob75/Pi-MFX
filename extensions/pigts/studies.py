"""Original interactive curriculum. Theory algorithms and new studies, no transcriptions."""
import hashlib
import importlib.util
import json
from pathlib import Path
import random
import time


def component(name):
    spec=importlib.util.spec_from_file_location("studies_"+name,Path(__file__).with_name(name+".py"));module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


music=component("music");practice=component("practice");rhythm=component("rhythm")
# id, level, title, measurable task, prerequisites. All text and note studies are original.
ROWS=[
 ("cleanNotes",1,"Clean notes and deliberate release","Hold a clear pitch, then silence the strings. Finger pressure is self-checked.",[]),
 ("strings",1,"String and open-note navigation","Read a string/open-note cue, identify its pitch and play it. Physical string choice is guided.",[]),
 ("diagrams",1,"Read a diagram, then play it","Decode original TAB and fret-position cards into sounding notes.",["strings"]),
 ("alphabet",1,"The musical alphabet","Name the next pitch, including sharps/flats, then play it.",[]),
 ("counting",1,"Count, then play the beat","Count the model and place clear guitar attacks on the clock.",[]),
 ("changes",1,"Prepare a chord change","Identify a shared tone and play an original chord-tone transition.",["diagrams"]),
 ("firstPiece",2,"Your first complete study","Perform an original beginning, middle and ending on the engine clock.",["counting","diagrams"]),
 ("strumChanges",2,"Keep the pulse through changes","Follow changing chord cues without stopping the strumming pulse; timing is measured.",["changes","counting"]),
 ("muting",2,"Sound and silence","Separate intentional notes from silent gaps; physical muting method is guided.",["cleanNotes"]),
 ("capo",2,"Capo and sounding pitch","Calculate a sounding pitch and play it in the selected tuning/capo.",["alphabet"]),
 ("majorMinor",2,"Major and minor home notes","Compare parallel and relative keys, identify the relationship and play its tones.",["alphabet"]),
 ("rhythmRead",2,"Read notes, ties and rests","Read a rhythmic chart and perform its attacks and quiet cells.",["counting"]),
 ("tuningEar",2,"Listen and match a reference","Hear an original reference and settle your guitar pitch inside the target band.",["cleanNotes"]),
 ("diatonic",3,"Build the chords in a key","Identify chord quality from scale degrees, then arpeggiate the chord.",["majorMinor"]),
 ("transpose",3,"Numbers to chords in another key","Translate Roman/Nashville-style scale-degree numbers into pitches and play them.",["diatonic"]),
 ("bluesForm",3,"Follow a twelve-bar blues","Choose the chord at a bar in the form, then play an original response/turnaround.",["transpose"]),
 ("melodyPositions",3,"One melody, different positions","Play the same original phrase at different suggested fret positions.",["diagrams","alphabet"]),
 ("embellish",3,"Add and resolve chord colour","Identify suspended/added tones and play their resolution.",["diatonic"]),
 ("fills",3,"Chords with melodic answers","Play an original chord-tone figure followed by a short melodic fill.",["changes"]),
 ("earBass",3,"Hear and reconstruct a bass line","Listen to an original line, identify its movement and play it back.",["tuningEar"]),
 ("modes",4,"Hear a mode's characteristic note","Identify and play the note that distinguishes two modal colours.",["majorMinor"]),
 ("pentBlend",4,"Major/minor pentatonic colour","Distinguish the thirds and apply an original major/minor answer phrase.",["majorMinor"]),
 ("targetNotes",4,"Approach a chord tone","Identify the landing note and approach it chromatically in an original line.",["diatonic"]),
 ("function",4,"Home, movement and resolution","Identify harmonic function and play a cadence's chord tones.",["diatonic"]),
 ("meter",4,"Three beats or two groups of three?","Count and perform a compound-meter chart; compare with the theory variant.",["rhythmRead"]),
 ("displacement",4,"Move a phrase off the beat","Perform syncopated attack cells without moving the underlying pulse.",["counting"]),
 ("compose",4,"Build an eight-bar answer","Choose phrase endings and perform your original generated melody; musical taste is self-reviewed.",["targetNotes"]),
 ("secondary",5,"Secondary dominants and borrowed colour","Identify the temporary destination and play a resolving progression fragment.",["function"]),
 ("dropVoicings",5,"Open up a seventh chord","Identify a drop-2/drop-3 operation and play the resulting tones separately.",["diatonic"]),
 ("bassMelody",5,"Bass and melody independence","Practise the two voices separately and interleaved; review simultaneous playing by recording.",["fills"]),
 ("tensions",5,"Tension with a destination","Choose a resolving tension and play the approach and landing.",["targetNotes","secondary"]),
 ("comping",5,"Make space for another part","Listen to the model bar, then answer in its gaps on the engine clock.",["strumChanges"]),
 ("reading",5,"Read through position changes","Decode pitches, accidentals and octave/position cues in original notation cards.",["diagrams","rhythmRead"]),
 ("performance",5,"Keep going and finish together","Perform a continuous original chart; missed cells pass so you can recover on the next beat.",["firstPiece"]),
]
CATALOG={r[0]:{"id":r[0],"level":r[1],"title":r[2],"task":r[3],"prerequisites":r[4]} for r in ROWS}
DEFAULTS={"lesson":"alphabet","variant":"guided","mode":"practice","bpm":60,"rounds":1,"seed":0}
TIMED={"counting":("subdivisions",1),"firstPiece":("subdivisions",2),"strumChanges":("strumming",2),"rhythmRead":("rests",2),"meter":("subdivisions",1),"displacement":("syncopation",2),"comping":("listenReply",2),"performance":("subdivisions",2)}


def settings(patch,previous=None):
    if not isinstance(patch,dict):raise ValueError("Choose lesson settings")
    result={**DEFAULTS,**{k:v for k,v in (previous or {}).items() if k in DEFAULTS},**{k:v for k,v in patch.items() if k in DEFAULTS}}
    if not isinstance(result["lesson"],str) or result["lesson"] not in CATALOG or result["variant"] not in ("guided","listen","theory","challenge") or result["mode"] not in ("practice","game"):raise ValueError("Choose a listed lesson, approach and mode")
    for key,lo,hi in (("bpm",30,160),("rounds",1,4),("seed",0,2147483647)):music.integer(result[key],lo,hi,key)
    return result


def plan(config,options):
    options=settings(options);ident=options["lesson"];meta=CATALOG[ident];rng=random.Random(options["seed"])
    config=music.settings({"family":"notes","scale":"major","mode":"wait","duration":0,"rounds":1,"click":False,"ladder":False,"scalePosition":"","connectPosition":False,"fromFret":0,"toFret":config["frets"]-config["capo"],"bpm":options["bpm"],"maximumBpm":max(config["maximumBpm"],options["bpm"]),"labels":"none" if options["variant"] in ("theory","challenge","listen") else "notes"},config)
    if ident=="tuningEar":config["toleranceCents"]=8
    board=[c for c in music.positions(config) if 20<=440*2**((c["midi"]-69)/12)<=2000]
    roots=sorted({c["midi"] for c in board if c["midi"]%12==config["root"]})
    if not roots:raise ValueError("This root is not playable in the selected tuning; choose another key or more frets")
    root=min(roots,key=lambda n:abs(n-60));units=[];steps=[]
    def pitch(offset):
        candidates=sorted({c["midi"] for c in board if c["midi"]%12==(root+offset)%12})
        if not candidates:raise ValueError("The lesson needs pitches outside this tuning/neck; choose another key or a wider neck")
        return min(candidates,key=lambda n:abs(n-root-offset))
    def unit(question,answer,others,offsets,explain,visual="notes",absolute=None):
        choices=list(dict.fromkeys([str(answer)]+[str(x) for x in others if str(x)!=str(answer)]));rng.shuffle(choices)
        units.append({"question":question,"answer":str(answer),"choices":choices,"explain":explain,"notes":absolute if absolute is not None else [pitch(n) for n in offsets],"visual":visual})
    major=[0,2,4,5,7,9,11];roman=["I","ii","iii","IV","V","vi","vii°"]
    for turn in range(4):
        d=turn%4;offset=major[(turn+options["seed"])%7];name=music.NAMES[(root+offset)%12]
        if ident in ("cleanNotes","muting","tuningEar"):
            unit("Which sound should follow the clear note?","Silence" if ident!="tuningEar" else "The same pitch",["A louder attack","Any higher note"],[offset],"Listen, play the indicated pitch, and hold it steadily. Release fully for silence." if ident!="tuningEar" else "Use Listen, then match the reference. Only pitch stability is measured.")
        elif ident=="strings":
            string=turn%len(config["courses"]);midi=config["courses"][string][0]+config["capo"]
            unit(f"What sounds on open string/course {len(config['courses'])-string} in this tuning?",music.note_name(midi),[music.note_name(midi+1),music.note_name(midi+12)],[],"Open means no fret pressed above the nut/capo. Another string may produce the same pitch.","tab",[midi])
            units[-1]["positions"]=[{"string":string,"fret":0}]
        elif ident=="reading" and d in (1,2):
            natural=d==2
            unit("With a G-major key signature, this natural sign changes F-sharp to…" if natural else "In a G-major key signature, which written note is automatically sharp?","F natural" if natural else "F",["F sharp","G natural"] if natural else ["C","G"],[],"A key signature applies throughout the staff. A natural sign cancels that pitch's alteration for the relevant notation context.","staff",[65 if natural else 66])
            units[-1].update(keySignature="G",natural=natural)
        elif ident in ("diagrams","reading"):
            midi=pitch(offset+(12 if ident=="reading" and turn%2 else 0));cell=min((c for c in board if c["midi"]==midi),key=lambda c:c["fret"])
            unit(f"Read string {cell['stringNumber']}, fret {cell['fret']} above capo. Which pitch?",music.note_name(midi),[music.note_name(midi+1),music.note_name(midi-1)],[],"Read string and fret together, then play the sounding pitch.","staff" if ident=="reading" else "tab",[midi])
        elif ident=="alphabet":
            if turn%2:
                flats={1:"Db",3:"Eb",6:"Gb",8:"Ab",10:"Bb"};pc=list(flats)[(options["seed"]+turn)%5]
                unit(f"{music.NAMES[pc]} can also be named which flat?",flats[pc],[flats[n] for n in flats if n!=pc][:2],[pc-root%12],"These are enharmonic names for the same sounding pitch on an equal-tempered guitar. Identify it, then play it.","alphabet")
            else:
                start=(4 if options["seed"]%2 else 11) if turn==2 else (root+options["seed"])%12;next_pc=(start+1)%12
                unit(f"One semitone above {music.NAMES[start]} is…",music.NAMES[next_pc],[music.NAMES[(start+2)%12],music.NAMES[start]],[next_pc-root%12],"Move one fret for one semitone. E–F and B–C have no intervening sharp/flat.","alphabet")
        elif ident=="changes":
            patterns=[[0,4,7,0,5,9],[0,4,7,0,4,9],[5,9,12,5,9,14],[7,11,14,7,11,16]]
            common=[0,0,5,7][d];first_only=[7,7,12,14][d];second_only=[9,9,14,16][d]
            unit("Which displayed pitch belongs to both chord-tone groups?",music.NAMES[(root+common)%12],[music.NAMES[(root+first_only)%12],music.NAMES[(root+second_only)%12]],patterns[d],"Find a shared tone before moving. A guide finger can reduce motion, but audio does not verify finger identity.")
        elif ident=="fills":
            patterns=[[0,4,7,4,5,9,12],[5,9,12,9,7,11,14],[7,11,14,11,0,4,7],[9,12,16,12,5,9,12]]
            unit("Which common tone links these chord-tone groups?",music.NAMES[(root+patterns[d][2])%12],[music.NAMES[(root+1)%12],music.NAMES[(root+6)%12]],patterns[d],"Find the shared pitch first. Use the diagram as a movement suggestion; finger identity is not measured.")
            units[-1]["question"]="Name the highlighted third tone of the first chord-tone group."
        elif ident=="capo":
            shape=(root+turn*2)%12;capo=turn+1
            unit(f"With virtual capo {capo}, a {music.NAMES[shape]} shape-pitch sounds as…",music.NAMES[(shape+capo)%12],[music.NAMES[(shape+capo+1)%12],music.NAMES[(shape+capo+5)%12]],[shape+capo-root%12],"A capo raises sounding pitch by one semitone per fret. Keep your real guitar as configured and play the calculated pitch at its shown position.","capo")
        elif ident=="majorMinor":
            relative=turn%2==0;answer=music.NAMES[(root+9)%12]+" minor" if relative else music.NAMES[root%12]+" minor"
            unit("Name the "+("relative" if relative else "parallel")+f" minor of {music.NAMES[root%12]} major.",answer,[music.NAMES[(root+2)%12]+" minor",music.NAMES[(root+5)%12]+" minor"],[0,4,7,9,12] if relative else [0,4,7,0,3,7],"Relative keys share a pitch collection. Parallel keys share the same root.")
        elif ident=="diatonic":
            degree=[0,1,4,5][d];quality="major" if degree in (0,3,4) else "minor";third=4 if quality=="major" else 3
            unit(f"In a major key, degree {degree+1} builds which triad quality?",quality,["major","minor","diminished"],[major[degree],major[degree]+third,major[degree]+7],"Stack alternate scale notes to build a triad. Then play its three tones.","chord")
        elif ident=="transpose":
            degree=[0,3,4,5][d]
            unit(f"In {music.NAMES[root%12]} major, {roman[degree]} (number {degree+1}) has which root?",music.NAMES[(root+major[degree])%12],[music.NAMES[(root+1)%12],music.NAMES[(root+6)%12]],[major[degree],major[degree]+(3 if degree==5 else 4),major[degree]+7],"Numbers describe a chord's scale-degree root, so the same progression can move between keys.","chord")
        elif ident=="bluesForm":
            bar=[1,5,9,12][d];chord=[0,5,7,7][d]
            unit(f"In this basic twelve-bar form, which chord is at bar {bar}?",["I","IV","V","V"][d],["I","IV","V"],[chord,chord+4,chord+7,chord+10,0] if d<3 else [7,6,5,4,0],"This form is I I I I / IV IV I I / V IV I V. Learn the changes before embellishing the turnaround.","form")
        elif ident=="melodyPositions":
            notes=[pitch(n) for n in [0,2,4,7,4,2,0]]
            unit("Moving the same melody to another position changes…","Its location, not its pitches",["Its key automatically","Its rhythm automatically"],[],"Follow the alternate suggested positions. The detector checks pitches, not the physical strings.","tab",notes)
            windows=[f for f in range(config["frets"]-config["capo"]-3) if all(any(c["midi"]==midi and f<=c["fret"]<=f+4 for c in board) for midi in notes)]
            if len(windows)<2:raise ValueError("This melody needs at least two playable fret windows; include more strings/frets or choose another key")
            window=windows[turn*max(1,len(windows)//4)%len(windows)]
            units[-1]["positions"]=[{"string":c["string"],"fret":c["fret"]} for midi in notes for c in [min((c for c in board if c["midi"]==midi and window<=c["fret"]<=window+4),key=lambda c:abs(c["fret"]-window-2))]]
        elif ident=="embellish":
            suspended=turn%2==0
            unit("A sus4 replaces the third with which interval?" if suspended else "An add9 adds which scale-degree colour?","Fourth" if suspended else "Ninth",["Third","Seventh"],[0,5,7,0,4,7] if suspended else [0,4,7,14,12],"Hear the suspended fourth settle to a third, or hear the extra ninth against a basic triad.","chord")
        elif ident=="earBass":
            line=[[0,5,7,0],[0,9,5,7],[0,2,5,0],[7,5,2,0]][d]
            if d==1:line=[0,-3,-7,-5]
            unit("After listening, identify the first bass movement.",["Up a fourth","Down a minor third","Up a whole step","Down a whole step"][d],["Same pitch","Up a semitone"],line,"Sing or hum if useful, then find the notes on guitar. Vocal accuracy is not measured.")
        elif ident=="modes":
            mode=["Dorian","Lydian","Mixolydian","Phrygian"][d];tone=[9,6,10,1][d]
            unit(f"Which colour is highlighted in {mode}?",["Natural sixth","Raised fourth","Flat seventh","Flat second"][d],["Major seventh","Perfect fifth"],[0,3 if d in (0,3) else 4,7,tone,0],"Compare the characteristic tone with the root, then use it in this original phrase.")
        elif ident=="pentBlend":
            minor=turn%2==0
            unit("Which third gives this phrase its "+("minor" if minor else "major")+" colour?","Minor third" if minor else "Major third",["Minor third","Major third","Perfect fifth"],[0,3 if minor else 4,5 if minor else 2,7,10 if minor else 9,0],"Hear the third against the root before mixing both colours over a suitable blues harmony.")
        elif ident in ("targetNotes","tensions"):
            target=[4,7,11,0][d]
            unit("A chromatic approach resolves to which displayed chord tone?",music.NAMES[(root+target)%12],[music.NAMES[(root+target+1)%12],music.NAMES[(root+target+6)%12]],[target-1,target,target+1,target],"The approach is one semitone away. The landing note supplies the resolution.")
        elif ident=="function":
            answer=["Home / tonic","Departure / subdominant","Tension / dominant","Tension resolving home"][d]
            tones=[[0,4,7],[5,9,12],[7,11,14,17],[7,11,14,17,0,4,7]][d]
            unit("Name the harmonic role of this displayed group: "+["I","IV","V7","V7 → I"][d],answer,["Home / tonic","Departure / subdominant","Tension / dominant","Tension resolving home"],tones,"Listen for stability, movement away, and the dominant's pull back to the home chord.","chord")
        elif ident=="secondary" and d>=2:
            offset=8 if d==2 else 10
            unit("In a major key, the borrowed minor iv adds which changed degree?" if d==2 else "A borrowed flat-VII chord adds which root colour?","Flat sixth" if d==2 else "Flat seventh",["Major third","Major seventh"],[5,8,12,0,4,7] if d==2 else [10,14,17,0,4,7],"These chords borrow colour from the parallel minor. Hear the changed pitch resolve into the major key.","chord")
        elif ident=="secondary":
            destination=[5,7][d]
            unit("What does the dominant in this resolving pair point towards?",music.NAMES[(root+destination)%12],[music.NAMES[(root+destination+2)%12],music.NAMES[(root+destination+6)%12]],[destination+7,destination+11,destination+14,destination+17,destination,destination+4,destination+7],"A dominant can point to the home chord or temporarily tonicize another destination. Hear and play the resolution.","chord")
        elif ident=="compose":
            ending=[0,4,7,0][d]
            unit(f"Choose the planned ending for phrase {turn+1}: the "+["root","third","fifth","root"][d]+".",music.NAMES[(root+ending)%12],[music.NAMES[(root+1)%12],music.NAMES[(root+6)%12]],[rng.choice([0,2,4,7,9]) for _ in range(7)]+[ending],"These original generated fragments form an eight-bar sketch at four notes per bar. Record a freer version and review its musical shape.")
        elif ident=="dropVoicings":
            drop=2 if turn%2==0 else 3;offsets=[0,4,-5,11] if drop==2 else [0,-8,7,11]
            unit(f"To make drop-{drop}, which voice in a close four-note chord moves down an octave?","Second highest" if drop==2 else "Third highest",["Highest","Lowest"],sorted(offsets),"Count from the top voice. The tones are practised separately here; a playable simultaneous grip needs a voicing check.","chord")
        elif ident=="bassMelody":
            unit("Which part should keep a steady foundation?","The bass pulse",["Only the loudest note","Every note at a new tempo"],[0,12,7,14,0,16,7,14],"Prepare the bass and melody in this interleaved study, then record them together. Simultaneous independence is self-reviewed.")
        elif ident=="counting":
            questions=[("How many quarter-note beats fill a 4/4 bar?","Four"),("How many eighth notes fill one quarter-note beat?","Two"),("How many equal attacks make one triplet subdivision?","Three"),("At 60 quarter BPM, one quarter-note beat lasts…","One second")]
            question,answer=questions[d];unit(question,answer,["Five","Half a second","Six"],[0,2,4,0],"Count the pulse first, then divide it evenly. The playing variant measures your attacks against the Pi-MFX clock.","rhythm")
        elif ident=="rhythmRead":
            question,answer=[("A tie joining two notes of the same pitch means…","Hold without a new attack"),("During a written rest you should…","Leave the marked time quiet"),("A dotted quarter lasts how many eighth notes?","Three"),("Two tied eighth notes last as long as…","One quarter note")][d]
            unit(question,answer,["Attack both notes again","Ignore the pulse","Four quarter notes"],[0,0,2,0],"Separate note duration from attack count. Read the chart before starting the clocked playing variant.","rhythm")
        elif ident=="strumChanges":
            degree=[0,5,3,4][d];quality="minor" if degree==5 else "major"
            unit(f"For this I–vi–IV–V pattern in {music.NAMES[root%12]} major, which root is next at chord {d+1}?",music.NAMES[(root+major[degree])%12],[music.NAMES[(root+1)%12],music.NAMES[(root+6)%12]],[major[degree],major[degree]+(3 if quality=="minor" else 4),major[degree]+7],"Prepare the next chord while maintaining a steady strumming motion. The clocked variant scores attacks; check the physical chord grip yourself.","chord")
        elif ident in ("firstPiece","performance","comping","displacement"):
            prompts={"firstPiece":[("What prepares your first entry?","Listen to the count-in"),("Where should the middle phrase lead?","Towards the planned ending"),("What helps an ending sound settled?","The chosen home tone"),("How should you compare another attempt?","Listen to the recording")],"performance":[("After a missed note, what keeps the performance moving?","Rejoin at the next known beat"),("When should the last note stop?","At the planned ending"),("What makes a reliable entrance?","Knowing the count-in and first note"),("What should the next review focus on?","A specific repeatable difficulty")],"comping":[("When the model is playing, your task is…","Listen and leave space"),("Where does your response belong?","In the marked reply bar"),("Why leave room in accompaniment?","To support the other part"),("What anchors a sparse reply?","A steady pulse")],"displacement":[("Moving a phrase's entry changes…","Its placement against the beat"),("An off-beat attack falls…","Between the numbered beats"),("What stays stable during displacement?","The underlying pulse"),("How do you prepare an off-beat entrance?","Count the preceding subdivision")]}
            question,answer=prompts[ident][d]
            unit(question,answer,["Restart at every mistake","Make every note louder","Change tempo at random"],[[0,2,4,7,4,2,0,0],[5,4,2,0,7,4,2,0]][d%2],"Identify the musical intention, practise this original preparation phrase, then apply it in the clocked playing variant.","rhythm")
        elif ident=="meter":
            compound=turn%2==0
            unit("How many primary groups are counted in "+("6/8" if compound else "3/4")+" here?","Two groups of three eighths" if compound else "Three groups of two eighths",["Six equal primary beats","One unchanging group"],[0,2,4,5,7,9],"Both examples contain six eighth notes; their primary grouping differs.","rhythm")
        else:
            unit("What stays constant while the pattern changes?","The underlying pulse",["Every attack's volume","The number of notes in every bar"],[0,2,4,7,4,2,0],"Count the pulse, then play the original preparation phrase.")
    timed=ident in TIMED and options["variant"]!="theory"
    if timed:
        bars=(4 if ident!="performance" else 8)*options["rounds"]
        if bars>16:raise ValueError("This clocked study supports up to 16 bars; reduce repetitions")
        family,division=TIMED[ident];patch={"family":family,"division":division,"bpm":options["bpm"],"bars":bars,"verification":"pitch" if ident in ("firstPiece","performance") else "onset","accompaniment":"none"}
        if options["variant"]=="listen":patch["family"]="listenReply"
        if ident=="meter":patch.update(beats=6,unit=8)
        lesson=rhythm.plan(config,rhythm.settings(patch));melody=[0,2,4,7,4,2,0,0,5,4,2,0,7,4,2,0]
        for i,step in enumerate(lesson["steps"]):
            melody_index=i%8+(8*((step["bar"]-1)//2%2) if options["variant"]=="listen" else 8*((step["bar"]-1)%2))
            midi=pitch(melody[melody_index])
            cell=min((c for c in board if c["midi"]==midi),key=lambda c:c["fret"])
            step.update(midi=midi,accepts=[midi],note=music.note_name(midi),position={"string":cell["string"],"fret":cell["fret"]},pitchClass=False)
            if ident=="strumChanges":step["prompt"]="Bar "+str(step["bar"])+" · "+["I","vi","IV","V"][(step["bar"]-1)%4]+" · timing scored, chord grip self-checked"
        if options["variant"]=="listen" and ident in ("firstPiece","performance"):
            length=bars*4;lesson["guide"]["cycleQuarters"]=length
            lesson["guide"]["cues"]=[{"voice":0,"quarter":q,"frequency":1760 if q%4==0 else 1320,"gain":.1,"seconds":.025} for q in range(length)]
            lesson["guide"]["cues"].extend({"voice":1,"quarter":s["quarter"],"frequency":440*2**((s["midi"]-69)/12),"gain":.07,"seconds":min(.28,s["durationQuarter"]*60/options["bpm"]*.8)} for s in lesson["steps"] if s["kind"]=="listen")
    else:
        lesson=music.plan(config)
        for unit_index,item in enumerate(units*options["rounds"]):
            for note_index,midi in enumerate(item["notes"]):
                candidates=[c for c in board if midi in c["pitches"]]
                if not candidates:raise ValueError("A lesson reference is outside the playable detector range in this tuning; choose a lower tuning or another module")
                if ident=="dropVoicings" and midi not in {root+n for n in sorted([0,4,-5,11] if unit_index%2==0 else [0,-8,7,11])}:
                    raise ValueError("These open seventh-chord tones need a wider pitch range in this tuning")
                cell=sorted(candidates,key=lambda c:c["fret"])[unit_index%len(candidates)] if ident=="melodyPositions" else min(candidates,key=lambda c:c["fret"])
                if item.get("positions"):
                    fixed=item["positions"][note_index];cell=next(c for c in candidates if c["string"]==fixed["string"] and c["fret"]==fixed["fret"])
                steps.append({"index":len(steps),"midi":midi,"accepts":[midi],"note":music.note_name(midi),"prompt":"Play "+music.note_name(midi),"pitchClass":False,"position":{"string":cell["string"],"fret":cell["fret"]},"alternatives":[],"finger":None,"root":config["root"],"unit":unit_index,"question":item if note_index==0 else None,"holdSeconds":.3 if ident in ("cleanNotes","muting","tuningEar") else 0})
                if ident in ("cleanNotes","muting"):
                    steps.append({**steps[-1],"index":len(steps),"question":None,"quiet":True,"prompt":"Release and keep the strings quiet for 0.4 seconds","position":None})
        lesson["steps"]=steps
    lesson.update(title=meta["title"],instructions=meta["task"],study={"id":ident,"options":options,"level":meta["level"],"verification":"timing and exact pitches" if timed and ident in ("firstPiece","performance") else "attack timing / envelope estimates" if timed else "answer choices and individual pitches; physical technique self-checked"})
    if ident in ("cleanNotes","muting"):lesson["study"]["verification"]="stable pitch and gated silence; pressure/muting method self-checked"
    if ident=="tuningEar":lesson["study"]["verification"]="pitch matching within 8 cents and a stable hold; peg movement not verified"
    if ident=="bassMelody":lesson["study"]["verification"]="separate/interleaved component pitches; simultaneous independence reviewed by recording"
    lesson["id"]=hashlib.sha256(json.dumps(["studies-v1",options,music.signature(config)],sort_keys=True).encode()).hexdigest()[:20]
    if len(lesson["steps"])>256:raise ValueError("Choose fewer repetitions for this study")
    return lesson


class Details:
    def __init__(self,*args,**kwargs):
        self.quiz_correct=0;self.quiz_wrong=0;self.quiz_retries=set();self.answered=set();self.points=0;self.game_streak=0;self.hold_start=None;self.preview_until=0;self.model_counts={}
        super().__init__(*args,**kwargs)
        if self.plan.get("rhythm") and self.plan["study"]["options"]["variant"]=="listen":self.hints+=1
    def finish(self,completed,reason=""):
        if not self.active:return
        super().finish(completed,reason)
        self.result.update(type="studies",family=self.plan["study"]["id"],study=self.plan["study"],quizCorrect=self.quiz_correct,quizWrong=self.quiz_wrong,points=self.points,verification=self.plan["study"]["verification"])
    def state(self,full=False):
        value=super().state(full);target=self.target();question=target.get("question") if target and target["index"] not in self.answered else None
        details={"id":self.plan["study"]["id"],"mode":self.plan["study"]["options"]["mode"],"variant":self.plan["study"]["options"]["variant"],"quizCorrect":self.quiz_correct,"quizWrong":self.quiz_wrong,"points":self.points,"question":{"text":question["question"],"choices":question["choices"],"explain":question["explain"] if self.hints or self.plan["study"]["options"]["variant"]=="guided" else "","visual":question["visual"],"notes":question["notes"] if question["visual"] in ("tab","staff","chord") else [],"index":target["index"],"keySignature":question.get("keySignature"),"natural":question.get("natural",False)} if question else None}
        value.update(kind="studies",study=details)
        duration=.4 if target and target.get("quiet") else target.get("holdSeconds",0) if target else 0
        details["holdRequired"]=bool(duration);details["hold"]=min(1,max(0,(self.frame-self.hold_start)/(self.rate*duration))) if duration and self.hold_start is not None else 0
        if question and value.get("target"):value["target"].update(prompt=question["question"],note="Choose, then play",position=None)
        return value


class Wait(Details,practice.Session):
    def answer(self,index,answer):
        if time.monotonic()<self.preview_until:raise ValueError("Listen to the whole model first")
        target=self.target()
        if not self.active or target is None or target["index"]!=index or index in self.answered or not target.get("question"):raise ValueError("This question has changed")
        question=target["question"]
        if answer not in question["choices"]:raise ValueError("Choose one of the displayed answers")
        if answer==question["answer"]:
            self.answered.add(index);self.quiz_correct+=1;self._clear_attempt(self.frame);self._feedback("Now play the indicated notes","ready")
        else:
            if (index,answer) not in self.quiz_retries:self.quiz_wrong+=1;self.quiz_retries.add((index,answer))
            self.game_streak=0;self._feedback("Try another answer. "+question["explain"],"retry")
        self.revision+=1
    def _clear_attempt(self,frame):
        super()._clear_attempt(frame);self.hold_start=None
    def _hit(self,reading,target,frame):
        if target.get("holdSeconds"):
            if self.hold_start is None:self.hold_start=frame
            if frame-self.hold_start<self.rate*target["holdSeconds"]:return
        previous=self.correct;super()._hit(reading,target,frame)
        if self.correct>previous:
            self.game_streak+=1
            if self.plan["study"]["options"]["mode"]=="game":self.points+=10+min(10,self.game_streak)
        if self.result:self.result["points"]=self.points
    def feed(self,reading,frame,count,rate,timeline,bpm,playing,gate):
        if not self.active:return
        target=self.target()
        if time.monotonic()<self.preview_until:
            self.last_wall=time.monotonic();self.frame=frame+count;self.rate=rate;return
        if target.get("question") and target["index"] not in self.answered:
            self.last_wall=time.monotonic();self.frame=frame+count;self.rate=rate;return
        if target.get("quiet"):
            self.last_wall=time.monotonic();self.frame=frame+count;self.rate=rate
            if self.origin is not None:self.elapsed=max(0,(self.frame-self.origin)/rate)
            if reading.get("rms",0)<gate and not reading.get("clipped"):
                if self.hold_start is None:self.hold_start=frame
                if self.frame-self.hold_start>=rate*.4:
                    self.correct+=1;self.round_correct+=1
                    if self.plan["study"]["options"]["mode"]=="game":self.points+=10
                    self._feedback("Quiet gap confirmed","hit")
                    self._advance(self.frame)
            else:
                self.hold_start=None
                message="Input is clipped — reduce gain before continuing" if reading.get("clipped") else "Waiting for quiet input — release or mute the strings"
                if self.feedback!=message:self._feedback(message,"neutral")
            return
        if not reading.get("valid") or reading.get("clipped") or not any(abs(reading.get("midiFloat",-999)-m)*100<=self.config["toleranceCents"] for m in target["accepts"]):self.hold_start=None
        wrong=self.wrong;super().feed(reading,frame,count,rate,timeline,bpm,playing,gate)
        if self.wrong>wrong:self.game_streak=0


class Timed(Details,rhythm.Session):
    def confirms_pitch(self,reading,step):return abs(reading["midiFloat"]-step["midi"])*100<=self.config["toleranceCents"]
    def close_slot(self,index):
        previous=self.correct;super().close_slot(index)
        if self.correct>previous:
            self.game_streak+=1
            if self.plan["study"]["options"]["mode"]=="game":self.points+=10+min(10,self.game_streak)
        else:self.game_streak=0


def session_class(lesson):return Timed if "rhythm" in lesson else Wait


def record(progress,result):
    namespace="studyGame" if result["study"]["options"]["mode"]=="game" else "studies"
    if result["simulated"] or any(r["id"]==result["id"] for r in progress.get(namespace+"Sessions",[])):return
    practice.record(progress,result,namespace=namespace)
    totals=progress[namespace+"Totals"]
    for key in ("quizCorrect","quizWrong","points"):totals[key]=totals.get(key,0)+result[key]
