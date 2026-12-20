"""Frame-timed rhythm curriculum. Browser timing is never scoring evidence."""
import bisect
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import statistics
import time


def component(name):
    spec=importlib.util.spec_from_file_location("rhythm_"+name,Path(__file__).with_name(name+".py"))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


music,practice=component("music"),component("practice")
FAMILIES={
    "subdivisions":("Subdivision lock","Pick or tap one clear attack on each marked subdivision."),
    "subdivisionSwitch":("Subdivision changes","Change between quarters, eighths, triplets and sixteenths each bar without changing BPM."),
    "rests":("Play & rest","Hit the marked cells and silence the gaps. A ringing tail can break a rest."),
    "accents":("Accent control","First establish a normal attack level, then make the gold attacks stronger. Dynamics are relative envelope estimates."),
    "syncopation":("Off-beat syncopation","Follow the off-beat pattern and leave the unmarked cells quiet."),
    "strumming":("Strumming charts","Follow D/U suggestions through the rhythm. Audio verifies attack timing, not stroke direction."),
    "muted":("Muted chuck timing","Make short percussive attacks on X. Physical muting technique is guided, not proven from audio."),
    "lengths":("Note lengths & release","Attack on time, hold for half the cell, then release. Audible length is estimated from the input envelope."),
    "swing":("Swing eighths","Stretch the first eighth and shorten the second while holding a steady quarter pulse."),
    "shuffle":("Triplet shuffle","Play the first and last triplet positions; leave the middle triplet quiet."),
    "oddMeter":("Odd-meter grouping","Keep the grouped pulse in an odd meter. Follow the numbered bar rather than adding a beat."),
    "polyrhythm":("Two-against-three pathways","Play three evenly spaced attacks over two quarters, or four over three. The click carries the other pulse."),
    "sparse":("Sparse click","Keep the subdivision steady while the audible guide becomes sparse."),
    "twoFour":("Clicks on two & four","Keep the whole groove while the metronome marks only counts two and four."),
    "gap":("Gap-click timekeeping","Continue through silent bars. The engine schedules the gaps; browser refresh cannot move them."),
    "listenReply":("Hear & play rhythm","Listen to the model bar without playing, then copy its timing in the answer bar."),
    "groove":("Groove application","Apply the pattern with an engine bass guide, the current drum groove or a prepared backing track."),
}
DEFAULTS={"family":"subdivisions","bpm":80,"beats":4,"unit":4,"bars":4,"division":2,"swing":66,
    "pattern":"straight","click":"quarters","clickBars":1,"gapBars":1,"sparseEvery":2,"poly":"3:2",
    "verification":"onset","windowMs":90,"accompaniment":"none","bass":"rootFifth","hideGapCursor":True}
PATTERNS={"straight":"DDDDDDDD","offbeat":"-U-U-U-U","folk":"D-DU-UDU","funk":"D-XU-XDU","clave":"D--D--D-","space":"D---D-U-"}


def settings(patch,previous=None):
    if not isinstance(patch,dict):raise ValueError("Choose rhythm settings")
    value={**DEFAULTS,**{k:v for k,v in (previous or {}).items() if k in DEFAULTS},**{k:v for k,v in patch.items() if k in DEFAULTS}}
    for key,allowed in {"family":FAMILIES,"pattern":PATTERNS,"click":("quarters","subdivision","twoFour","sparse","gap","off"),
                        "poly":("3:2","4:3"),"verification":("onset","pitch"),"accompaniment":("none","bass","drums","drumsBass","backing"),"bass":("rootFifth","walking")}.items():
        if not isinstance(value[key],str) or value[key] not in allowed:raise ValueError("Invalid rhythm "+key)
    for key,lo,hi in (("bpm",30,240),("beats",2,12),("unit",4,8),("bars",1,16),("division",1,4),("swing",50,75),
                       ("clickBars",1,4),("gapBars",1,4),("sparseEvery",2,8),("windowMs",20,150)):
        music.integer(value[key],lo,hi,key)
    if value["unit"] not in (4,8):raise ValueError("Use quarter- or eighth-note meter units")
    if type(value["hideGapCursor"]) is not bool:raise ValueError("Silent-bar visual preference must be on or off")
    if value["family"] in ("sparse","twoFour","gap"):value["click"]=value["family"]
    return value


def catalog():
    return {"defaults":DEFAULTS,"families":[{"id":k,"name":v[0],"instructions":v[1]} for k,v in FAMILIES.items()],
            "patterns":[{"id":k,"chart":v} for k,v in PATTERNS.items()],"meters":[[2,4],[3,4],[4,4],[5,4],[6,8],[7,8],[9,8],[12,8]]}


def plan(config,options,seed=0):
    options=settings(options);family=options["family"];bar=options["beats"]*4/options["unit"]
    if family=="oddMeter" and options["beats"] not in (5,7,9):raise ValueError("Choose 5, 7 or 9 counts for the odd-meter pathway")
    if family=="twoFour" and options["beats"]<4:raise ValueError("Counts two and four need at least four counts in the bar")
    if family=="polyrhythm" and abs(bar/(2 if options["poly"]=="3:2" else 3)-round(bar/(2 if options["poly"]=="3:2" else 3)))>1e-6:
        raise ValueError("Use a bar divisible by two quarters for 3:2, or by three quarters for 4:3 (for example 3/4)")
    if family=="listenReply" and options["bars"]%2:raise ValueError("Listen-and-answer needs an even number of bars")
    click={"sparse":"sparse","twoFour":"twoFour","gap":"gap"}.get(family,options["click"])
    if click=="gap" and options["accompaniment"] in ("drums","drumsBass","backing"):
        raise ValueError("Silent-gap training uses the cue/bass guide only; continuous drums/backing would fill the gaps")
    if options["accompaniment"] in ("drums","drumsBass") and (options["beats"],options["unit"])!=(4,4):
        raise ValueError("The current drum-groove application uses 4/4; use the engine cue/bass guide for other meters")
    config=music.settings({"mode":"timed","rounds":1,"duration":0,"click":True,"ladder":False,"bpm":options["bpm"],"maximumBpm":max(options["bpm"],config["maximumBpm"])},config)
    cells=music.positions(config);roots=[c for c in cells if c["midi"]%12==config["root"]]
    if options["verification"]=="pitch" and not roots:raise ValueError("Include a root pitch in the selected Lab range")
    cell=min(roots or cells,key=lambda c:c["midi"]);steps=[]
    groups={5:[0,3],7:[0,3,5],9:[0,3,6]}.get(options["beats"],[0]) if family=="oddMeter" else [0]
    for number in range(options["bars"]):
        division=[1,2,3,4][number%4] if family=="subdivisionSwitch" else 3 if family=="shuffle" else 2 if family in ("strumming","swing","listenReply") else options["division"]
        if family=="polyrhythm":
            spacing=2/3 if options["poly"]=="3:2" else 3/4
            offsets=[i*spacing for i in range(round(bar/spacing))]
        else:
            offsets=[i/division for i in range(math.ceil(bar*division-1e-8))]
            if family=="swing":offsets=[math.floor(i/2)+(.01*options["swing"] if i%2 else 0) for i in range(len(offsets))]
        for i,offset in enumerate(offsets):
            end=offsets[i+1] if i+1<len(offsets) else bar
            marker=PATTERNS[options["pattern"]][i%8]
            if family=="rests":marker="-" if i%4 in (1,3) else "D"
            elif family=="syncopation":marker=PATTERNS["offbeat"][i%8]
            elif family=="strumming":marker=PATTERNS["folk" if options["pattern"]=="straight" else options["pattern"]][i%8]
            elif family=="shuffle":marker="-" if i%3==1 else "D"
            elif family=="muted":marker="X" if i%2 else "D"
            elif family in ("subdivisions","subdivisionSwitch","swing","polyrhythm","oddMeter","sparse","twoFour","gap","accents","lengths"):marker="D"
            if family=="listenReply":marker=PATTERNS["space" if options["pattern"]=="straight" else options["pattern"]][i%8]
            listen=family=="listenReply" and number%2==0
            kind="listen" if listen else "rest" if marker=="-" else "hit"
            accent=family=="accents" and number>0 and i%max(1,division*2)==0
            prompt="Listen to the model" if listen else "Rest — keep the input quiet" if kind=="rest" else "Strong attack" if accent else "Muted chuck · X" if marker=="X" else f"Attack · suggested {marker} stroke"
            steps.append({"index":len(steps),"midi":cell["midi"],"accepts":[cell["midi"]],"pitchClass":True,"note":cell["note"],"prompt":prompt,
                "position":{"string":cell["string"],"fret":cell["fret"]},"finger":None,"root":config["root"],"quarter":number*bar+offset,
                "durationQuarter":end-offset,"kind":kind,"marker":marker,"accent":accent,"groupStart":any(abs(offset-g*4/options["unit"])<1e-6 for g in groups),"bar":number+1,"gateQuarter":(end-offset)*.5 if family=="lengths" else None})
    if not steps or len(steps)>256:raise ValueError("Use fewer bars/subdivisions (up to 256 cells per run)")
    cycle_bars=options["clickBars"]+options["gapBars"] if click=="gap" else 2 if family=="listenReply" else options["sparseEvery"] if click=="sparse" else 1
    cycle=cycle_bars*bar;cues=[]
    def cue(voice,quarter,frequency=1320,gain=.11,seconds=.028):cues.append({"voice":voice,"quarter":round(quarter,8),"frequency":frequency,"gain":gain,"seconds":seconds})
    for number in range(cycle_bars):
        audible=click!="off" and not(click=="gap" and number>=options["clickBars"])
        if audible:
            if click=="subdivision":positions=[i/options["division"] for i in range(math.ceil(bar*options["division"]-1e-8))]
            elif click=="twoFour":positions=[i*4/options["unit"] for i in (1,3) if i<options["beats"]]
            elif click=="sparse":positions=[0] if number%options["sparseEvery"]==0 else []
            else:positions=[i*4/options["unit"] for i in range(options["beats"])]
            for q in positions:
                strong=any(abs(q-g*4/options["unit"])<1e-6 for g in groups)
                cue(0,number*bar+q,1760 if strong else 1320,.14 if strong else .095)
        if options["accompaniment"] in ("bass","drumsBass") and not(click=="gap" and number>=options["clickBars"]):
            root=36+config["root"]
            for i in range(math.ceil(bar)):
                scale=music.intervals(config)
                walk=[0,scale[min(2,len(scale)-1)],scale[min(4,len(scale)-1)],scale[min(5,len(scale)-1)]]
                offset=[0,7,12,7][i%4] if options["bass"]=="rootFifth" else walk[i%4]
                cue(2,number*bar+i,440*2**((root+offset-69)/12),.085,min(.22,(bar-i)*60/options["bpm"]*.8))
        if family=="listenReply" and number==0:
            for s in steps:
                if s["bar"]==1 and s["marker"]!="-":cue(1,s["quarter"],1000 if s["marker"]=="X" else 1880,.13,.035)
    if any(sum(c["voice"]==voice for c in cues)>64 for voice in range(3)):raise ValueError("Use a shorter cue cycle or lower subdivision")
    lead=math.ceil(max(2*bar,options["bpm"]/30)/bar)*bar
    guide={"startQuarter":lead,"endQuarter":lead+options["bars"]*bar,"cycleQuarters":cycle,"cues":cues}
    key=hashlib.sha256(json.dumps({"rules":2,"options":options,"music":music.signature(config)},sort_keys=True).encode()).hexdigest()[:20]
    return {"id":key,"title":FAMILIES[family][0],"instructions":FAMILIES[family][1],"settings":config,"rhythm":options,"steps":steps,"guide":guide,
            "rootName":music.NAMES[config["root"]],"scaleName":"Rhythm","positionVerification":"attack/pitch-only","seed":seed}


class Session(practice.Session):
    def __init__(self,lesson,profile,simulated,detector_config):
        super().__init__(lesson,profile,simulated,detector_config)
        self.options=lesson["rhythm"];self.end_quarter=lesson.get("repertoire",{}).get("endQuarter",self.options["bars"]*self.options["beats"]*4/self.options["unit"]);self.mode="rhythm";self.clock=True;self.armed=False;self.ready=False;self.arm_wall=time.monotonic()
        self.positions=[s["quarter"] for s in lesson["steps"]];self.slots=[{"attack":None,"uncertain":False,"clipped":False,"sound":0,"peak":0,"release":None,"lastSound":None,"broken":False} for _ in self.positions]
        self.last_event=0;self.previous_timeline=None;self.current_quarter=-1;self.display_index=0;self.reference_peaks=[]
        self.rests=self.rest_errors=self.extra=self.accent_hits=self.accent_misses=self.accent_ungraded=self.length_hits=self.length_misses=0
        self.phase="arming";self.feedback="Preparing the engine clock";self.normal_peak=None
        self.require_accents=False
        self.pending=set()
        self.last_attack_frame=None;self.last_attack_quarter=None

    def arm(self):
        if not self.active or self.armed:raise ValueError("This rhythm run is not waiting to arm")
        self.armed=True;self.arm_wall=time.monotonic();self.phase="waitingClock"

    def target(self):
        return self.plan["steps"][min(self.display_index,len(self.plan["steps"])-1)] if self.active else None

    def confirms_pitch(self,reading,step):
        return abs((reading["midiFloat"]-step["midi"]+6)%12-6)*100<=self.config["toleranceCents"]

    def feed(self,reading,frame,count,rate,timeline,bpm,playing,gate,meter=0):
        if not self.active:return
        self.last_wall=time.monotonic();self.rate=rate;self.frame=frame+count
        expected_meter=(self.options["beats"]<<8)|self.options["unit"]
        if not self.armed:return
        lead=self.plan["guide"]["startQuarter"]*rate*60/self.options["bpm"]
        if not self.ready:
            if playing and abs(bpm-self.options["bpm"])<.01 and (not meter or meter==expected_meter) and 0<=timeline<lead-rate*.2:
                self.origin=frame+lead-timeline;self.ready=True;self.phase="countIn";self.previous_timeline=timeline+count
            elif time.monotonic()-self.arm_wall>5:self.finish(False,"The engine clock did not start with enough count-in; try again")
            return
        if not playing or abs(bpm-self.options["bpm"])>.01 or (meter and meter!=expected_meter) or (self.previous_timeline is not None and timeline!=self.previous_timeline):
            self.finish(False,"Transport stopped, moved, or changed tempo/meter; completed cells were kept");return
        self.previous_timeline=timeline+count;quarter_frames=rate*60/bpm
        self.current_quarter=(self.frame-self.origin)/quarter_frames
        self.count_in=max(0,math.ceil((self.origin-self.frame)/(quarter_frames*4/self.options["unit"])))
        correction=self.original_detector.get("timingOffsetMs",0)*rate/1000
        if self.frame<self.origin-max(0,-correction):return
        self.phase="countIn" if self.frame<self.origin else "playing";self.elapsed=max(0,(self.frame-self.origin)/rate)
        self.display_index=max(0,min(len(self.positions)-1,bisect.bisect_right(self.positions,self.current_quarter)-1))
        sound_quarter=(self.frame-correction-self.origin)/quarter_frames
        sound_index=max(0,min(len(self.positions)-1,bisect.bisect_right(self.positions,sound_quarter)-1))
        target=self.plan["steps"][sound_index];slot=self.slots[sound_index]
        signal=reading.get("rms",0)>=gate
        if target["kind"]!="listen" and 0<=sound_quarter<self.end_quarter:
            if signal:self.active_frames+=count
            if reading.get("clipped"):slot["uncertain"]=True;slot["clipped"]=True
            if self.options["verification"]=="pitch" and target["kind"]=="hit" and target["marker"]!="X" and signal and not reading.get("valid") and not (slot["attack"] and slot["attack"]["pitch"]):slot["uncertain"]=True
            if signal:
                slot["sound"]+=count;slot["lastSound"]=self.frame
            elif slot["lastSound"] is not None and self.frame-slot["lastSound"]>=rate*.03:slot["release"]=slot["lastSound"]
        for event in reading.get("events",[]):
            if event["kind"]!="attack" or event["id"]<=self.last_event:continue
            self.last_event=event["id"]
            at=event.get("correctedFrame",event["frame"]);q=(at-self.origin)/quarter_frames
            if q<0 or q>=self.end_quarter:continue
            sounding=max(0,min(len(self.positions)-1,bisect.bisect_right(self.positions,q)-1))
            if self.plan["steps"][sounding]["kind"]=="listen":continue
            self.attacks+=1
            near=bisect.bisect_left(self.positions,q);candidates=[i for i in (near-1,near,near+1) if self.index<=i<len(self.positions) and self.plan["steps"][i]["kind"]=="hit"]
            candidate=min(candidates,key=lambda i:abs(self.positions[i]-q)) if candidates else None
            window=min(self.options["windowMs"]/1000,self.plan["steps"][candidate]["durationQuarter"]*60/bpm*.3) if candidate is not None else 0
            if candidate is not None and abs(self.positions[candidate]-q)*60/bpm<=window and self.slots[candidate]["attack"] is None:
                dest=self.slots[candidate]
                if reading.get("clipped"):dest["uncertain"]=True;dest["clipped"]=True;continue
                dest["attack"]={"raw":event["frame"],"at":at,"error":(q-self.positions[candidate])*60/bpm*1000,"pitch":False}
                self.pending.add(candidate)
                self.last_attack_frame=event["frame"];self.last_attack_quarter=self.positions[candidate]
                dest["peak"]=reading.get("peak",reading.get("rms",0));self._feedback("Attack captured — keep the pulse","ready")
            else:
                self.extra+=1
                if self.plan["steps"][sounding]["kind"]=="rest":self.slots[sounding]["broken"]=True
                else:self.wrong+=1;self.streak=0;self._feedback("Extra or off-grid attack — return to the pattern","retry")
        for i in tuple(self.pending):
            data=self.slots[i];attack=data["attack"]
            if not attack:continue
            if abs(self.frame-attack["raw"])<rate*.06:data["peak"]=max(data["peak"],reading.get("peak",0))
            if reading.get("valid") and reading.get("noteActive") and not reading.get("clipped") and abs(self.frame-attack["raw"])<rate*.2:
                if self.confirms_pitch(reading,self.plan["steps"][i]):
                    attack["pitch"]=True
                    if not data["clipped"]:data["uncertain"]=False
                elif not attack["pitch"] and self.frame-attack["raw"]>=rate*(reading.get("windowMs",40)/1000+.02):attack["wrongPitch"]=True
        grace=abs(self.original_detector.get("timingOffsetMs",0))/1000+.07
        while self.index<len(self.positions):
            step=self.plan["steps"][self.index]
            if self.frame<self.origin+(step["quarter"]+step["durationQuarter"])*quarter_frames+grace*rate:break
            self.close_slot(self.index);self.pending.discard(self.index);self.index+=1;self.revision+=1
        if self.index==len(self.positions):self.finish(True)

    def close_slot(self,index):
        target=self.plan["steps"][index];data=self.slots[index];kind=target["kind"]
        if kind=="listen":return
        attack=data["attack"];passed=False
        if not data["clipped"] and attack and self.options["verification"]=="pitch" and not attack["pitch"] and attack.get("wrongPitch"):
            self.wrong+=1;self.streak=0;self._feedback("The attack was on time, but the pitch needs another try","retry");return
        if data["uncertain"] or (attack and self.options["verification"]=="pitch" and target["marker"]!="X" and not attack["pitch"]):
            self.ungraded+=1;self._feedback("Unclear input — neutral cell","neutral");return
        if kind=="rest":
            allowed=self.rate*target["durationQuarter"]*60/self.bpm*.15
            if not data["broken"] and data["sound"]<=allowed:self.rests+=1;passed=True
            else:self.rest_errors+=1;self.wrong+=1;self._feedback("The rest sounded — mute earlier","retry")
        elif attack:
            passed=True;self.timing.append(attack["error"])
            if target["gateQuarter"] is not None:
                desired=self.origin+(target["quarter"]+target["gateQuarter"])*self.rate*60/self.bpm
                release=data["release"]-self.original_detector.get("timingOffsetMs",0)*self.rate/1000 if data["release"] is not None else None
                passed=release is not None and abs(release-desired)<=self.rate*.10
                if passed:self.length_hits+=1
                else:self.length_misses+=1;self.wrong+=1;self._feedback("Check the hold/release length","retry")
            if target["accent"]:
                if len(self.reference_peaks)>=3 and self.normal_peak and data["peak"]>0:
                    if data["peak"]>=self.normal_peak*1.35:self.accent_hits+=1
                    else:
                        self.accent_misses+=1
                        if self.require_accents:passed=False;self.wrong+=1;self._feedback("Make the marked attack stronger than your normal level","retry")
                else:
                    self.accent_ungraded+=1
                    if self.require_accents:self.ungraded+=1;self._feedback("Accent reference unclear — neutral target","neutral");return
            elif data["peak"]>0:
                self.reference_peaks=(self.reference_peaks+[data["peak"]])[-24:];self.normal_peak=statistics.median(self.reference_peaks)
        else:self.missed+=1;self._feedback("Target passed — keep the pulse","miss")
        if passed:
            self.correct+=1;self.streak+=1;self.best_streak=max(self.best_streak,self.streak);self._feedback("Good rest" if kind=="rest" else "In time","hit")
        elif not data["uncertain"]:self.streak=0

    def tick(self):
        if self.active and (not self.armed or not self.ready) and time.monotonic()-self.arm_wall>10:self.finish(False,"Rhythm clock preparation timed out")
        super().tick()

    def finish(self,completed,reason=""):
        if not self.active:return
        total=self.correct+self.wrong+self.missed+self.ungraded
        accent_count=sum(s["accent"] for s in self.plan["steps"])
        accents_ok=not accent_count or (self.accent_hits+self.accent_misses>=accent_count*.75 and self.accent_hits/max(1,self.accent_hits+self.accent_misses)>=.8)
        if completed and self.timing and accents_ok and self.correct/max(1,self.correct+self.wrong+self.missed)>=.9 and self.ungraded/max(1,total)<=.25:self.clean_bpm=self.options["bpm"]
        super().finish(completed,reason)
        self.result.update(type="rhythm",family=self.options["family"],rhythmSettings=self.options,extraAttacks=self.extra,rests=self.rests,restErrors=self.rest_errors,
            accentHits=self.accent_hits,accentMisses=self.accent_misses,accentUngraded=self.accent_ungraded,lengthHits=self.length_hits,lengthMisses=self.length_misses,
            verification="attack timing / envelope estimates" if self.options["verification"]=="onset" else "attack timing and root pitch class",
            targetCount=sum(s["kind"]!="listen" for s in self.plan["steps"]),handTechnique="stroke direction/muting guided")

    def state(self,full=False):
        value=super().state(full);target=self.target()
        bar_index=max(0,math.floor(self.current_quarter/(self.options["beats"]*4/self.options["unit"])))
        click={"gap":"gap","sparse":"sparse"}.get(self.options["family"],self.options["click"])
        silent=self.active and self.phase=="playing" and ((click=="gap" and bar_index%(self.options["clickBars"]+self.options["gapBars"])>=self.options["clickBars"]) or (click=="sparse" and bar_index%self.options["sparseEvery"]!=0))
        if target:value["target"].update({k:target[k] for k in ("quarter","durationQuarter","kind","marker","accent","groupStart","bar")})
        value.update(kind="rhythm",rhythm={"phase":self.phase,"armed":self.armed,"quarter":round(self.current_quarter,5),"displayIndex":self.display_index,
            "beats":self.options["beats"],"unit":self.options["unit"],"bars":self.options["bars"],"extras":self.extra,"restErrors":self.rest_errors,
            "accentHits":self.accent_hits,"accentMisses":self.accent_misses,"accentUngraded":self.accent_ungraded,"lengthHits":self.length_hits,"lengthMisses":self.length_misses,
            "silent":silent,"hideCursor":silent and self.options["hideGapCursor"],"peakRatio":self.slots[self.display_index]["peak"]/self.normal_peak if self.normal_peak else None,
            "attackQuarter":self.last_attack_quarter,"attackAgeMs":(self.frame-self.last_attack_frame)*1000/self.rate if self.last_attack_frame is not None else None})
        if self.result:value["result"].update({k:self.result[k] for k in ("extraAttacks","rests","restErrors","accentHits","accentMisses","accentUngraded","lengthHits","lengthMisses","verification","targetCount")})
        return value


def record(progress,result):
    if result["simulated"] or any(r["id"]==result["id"] for r in progress.get("rhythmSessions",[])):return
    practice.record(progress,result,namespace="rhythm")
    totals=progress["rhythmTotals"]
    for key in ("extraAttacks","rests","restErrors","accentHits","accentMisses","accentUngraded","lengthHits","lengthMisses"):
        totals[key]=totals.get(key,0)+result[key]
