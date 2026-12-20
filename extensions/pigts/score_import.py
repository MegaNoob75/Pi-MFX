"""Bounded Standard MIDI import and canonical repertoire validation/storage."""
import base64
import bisect
import collections
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import time
import uuid

FILE_LIMIT=4*1024*1024
MAX_NOTES=20000
MAX_EVENTS=12000
MAX_BARS=2048


def number(value,lo,hi,label):
    if isinstance(value,bool) or not isinstance(value,(float,int)) or not math.isfinite(value) or not lo<=value<=hi:raise ValueError("Invalid "+label)
    return value


def integer(value,lo,hi,label):
    if type(value) is not int or not lo<=value<=hi:raise ValueError("Invalid "+label)
    return value


def text(value,limit=120):
    return str(value or "").replace("\x00","").strip()[:limit]


def canonical(value):
    try:return _canonical(value)
    except (AttributeError,TypeError,KeyError,IndexError,OverflowError):raise ValueError("Malformed score structure") from None


def _canonical(value):
    if not isinstance(value,dict) or value.get("schema")!="pigts-score-v1":raise ValueError("Unsupported score schema")
    title=text(value.get("title")) or "Untitled practice score"
    tracks=value.get("tracks")
    if not isinstance(tracks,list) or not 1<=len(tracks)<=32:raise ValueError("A score needs 1–32 tracks/staves")
    if not isinstance(value.get("meters",[]),list) or len(value.get("meters",[]))>512:raise ValueError("Score exceeds 512 meter markers")
    if not isinstance(value.get("tempos",[]),list) or len(value.get("tempos",[]))>1024:raise ValueError("Score exceeds 1024 tempo markers")
    meters=[]
    for item in value.get("meters",[{"quarter":0,"beats":4,"unit":4}])[:512]:
        meters.append({"quarter":number(item.get("quarter"),0,8192,"meter position"),"beats":integer(item.get("beats"),1,32,"meter counts"),"unit":integer(item.get("unit"),1,64,"meter unit")})
    if not meters or meters[0]["quarter"]!=0:meters.insert(0,{"quarter":0,"beats":4,"unit":4})
    if any(m["unit"] not in (1,2,4,8,16,32,64) for m in meters):raise ValueError("Unsupported meter unit")
    meters=sorted({m["quarter"]:m for m in meters}.values(),key=lambda m:m["quarter"])
    tempos=[]
    for item in value.get("tempos",[{"quarter":0,"bpm":120}])[:1024]:
        tempos.append({"quarter":number(item.get("quarter"),0,8192,"tempo position"),"bpm":number(item.get("bpm"),10,600,"source tempo")})
    if not tempos or tempos[0]["quarter"]!=0:tempos.insert(0,{"quarter":0,"bpm":120})
    tempos=sorted({t["quarter"]:t for t in tempos}.values(),key=lambda t:t["quarter"])
    result=[];notes_count=events_count=0;ids=set();end=0
    for track in tracks:
        if not isinstance(track,dict):raise ValueError("Invalid track")
        ident=text(track.get("id"),40)
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,40}",ident) or ident in ids:raise ValueError("Invalid/duplicate track id")
        ids.add(ident)
        courses=track.get("courses",[])
        if not isinstance(courses,list) or len(courses)>12:raise ValueError("Invalid source tuning")
        tuning=[]
        for course in courses:
            if not isinstance(course,list) or not 1<=len(course)<=2:raise ValueError("Invalid source string course")
            tuning.append([integer(n,0,108,"source open pitch") for n in course])
        events=[]
        for item in track.get("events",[]):
            q=number(item.get("quarter"),0,8192,"note position");duration=number(item.get("duration"),1/100000,256,"note duration")
            notes=[]
            for note in item.get("notes",[]):
                n={"midi":integer(note.get("midi"),0,127,"MIDI pitch"),"duration":number(note.get("duration",duration),1/100000,256,"pitch duration")}
                if "string" in note and "fret" in note:
                    n.update(string=integer(note["string"],0,11,"source string"),fret=integer(note["fret"],0,48,"source fret"))
                n["technique"]=text(note.get("technique"),100)
                notes.append(n)
            if not 1<=len(notes)<=16:raise ValueError("Events need 1–16 pitches")
            notes_count+=len(notes);events_count+=1
            if notes_count>MAX_NOTES or events_count>MAX_EVENTS:raise ValueError("Score exceeds 20,000 pitches / 12,000 events; split it before importing")
            events.append({"quarter":q,"duration":duration,"notes":notes,"sourceBar":integer(item.get("sourceBar",1),1,MAX_BARS,"source bar")})
            end=max(end,q+duration)
        events.sort(key=lambda e:e["quarter"])
        grouped=[]
        for event in events:
            if grouped and event["quarter"]==grouped[-1]["quarter"]:
                grouped[-1]["notes"].extend(event["notes"]);grouped[-1]["duration"]=max(grouped[-1]["duration"],event["duration"])
                if len(grouped[-1]["notes"])>16:raise ValueError("Simultaneous events exceed 16 pitches")
            else:grouped.append(event)
        events=grouped
        for i,event in enumerate(events):event["id"]=str(i)
        result.append({"id":ident,"name":text(track.get("name")) or ident,"courses":tuning,"capo":integer(track.get("capo",0),0,12,"source capo"),
            "percussion":bool(track.get("percussion",False)),"program":integer(track.get("program",0),0,127,"program"),"events":events})
    if not notes_count:raise ValueError("No playable note events found")
    bars=[]
    if value.get("bars"):
        for b in value["bars"]:
            if len(bars)>=MAX_BARS:raise ValueError("Score has too many bars")
            bars.append({"quarter":number(b.get("quarter"),0,8192,"bar position"),"duration":number(b.get("duration"),1/64,128,"bar duration"),
                "source":integer(b.get("source",len(bars)+1),1,MAX_BARS,"written bar"),"beats":integer(b.get("beats",4),1,32,"bar counts"),"unit":integer(b.get("unit",4),1,64,"bar unit")})
        if bars[0]["quarter"]!=0 or any(abs(bars[i]["quarter"]-bars[i-1]["quarter"]-bars[i-1]["duration"])>1e-6 for i in range(1,len(bars))):raise ValueError("Bars must form a continuous timeline starting at zero")
        if any(b["unit"] not in (1,2,4,8,16,32,64) for b in bars):raise ValueError("Unsupported bar meter unit")
        final=bars[-1]["quarter"]+bars[-1]["duration"]
        if any(e["quarter"]>=final for t in result for e in t["events"]):raise ValueError("The supplied bars do not cover every note onset")
    else:
        q=0;mi=0
        while q<end-1e-7:
            if len(bars)>=MAX_BARS:raise ValueError("Score exceeds 2048 bars")
            while mi+1<len(meters) and meters[mi+1]["quarter"]<=q+1e-7:mi+=1
            m=meters[mi];length=m["beats"]*4/m["unit"]
            if mi+1<len(meters) and q<meters[mi+1]["quarter"]<q+length:length=meters[mi+1]["quarter"]-q
            bars.append({"quarter":q,"duration":length,"source":len(bars)+1,"beats":m["beats"],"unit":m["unit"]});q+=length
    if str(value.get("format","")).startswith("MIDI"):
        starts=[b["quarter"] for b in bars]
        for track in result:
            for event in track["events"]:event["sourceBar"]=bisect.bisect_right(starts,event["quarter"])
    warnings=list(dict.fromkeys(text(w,240) for w in value.get("warnings",[]) if isinstance(w,str)))[:64]
    return {"schema":"pigts-score-v1","title":title,"artist":text(value.get("artist")),"format":text(value.get("format"),32),"tracks":result,
        "bars":bars,"meters":meters,"tempos":tempos,"warnings":warnings,"rights":text(value.get("rights"),256),"sourceName":text(value.get("sourceName"),160),"endQuarter":max(end,bars[-1]["quarter"]+bars[-1]["duration"])}


def midi(data,name="MIDI import"):
    if not isinstance(data,bytes) or not 14<=len(data)<=FILE_LIMIT or data[:4]!=b"MThd":raise ValueError("Select a Standard MIDI .mid/.midi file (up to 4 MiB)")
    length=struct.unpack_from(">I",data,4)[0]
    if length<6 or length>1024 or 8+length>len(data):raise ValueError("Invalid MIDI header")
    fmt,count,division=struct.unpack_from(">HHH",data,8)
    if fmt not in (0,1):raise ValueError("MIDI format 2 contains independent sequences; export format 0 or 1 for practice")
    if division&0x8000 or not division:raise ValueError("SMPTE MIDI timing is unsupported; export a PPQ-timed MIDI file")
    if fmt==0 and count!=1:raise ValueError("MIDI format 0 must have exactly one source track")
    if not 1<=count<=64:raise ValueError("MIDI supports at most 64 source tracks")
    pos=8+length;tempos=[];meters=[];tracks=[];warnings=[];total_notes=0;note_ons=0
    ignored=set()
    for ti in range(count):
        if pos+8>len(data) or data[pos:pos+4]!=b"MTrk":raise ValueError("Missing/truncated MIDI track")
        size=struct.unpack_from(">I",data,pos+4)[0];pos+=8;end=pos+size
        if end>len(data):raise ValueError("Truncated MIDI track data")
        tick=0;status=None;name_track="Track "+str(ti+1);programs={};notes={};held={};pedal={};channels=collections.defaultdict(list)
        def vlq():
            nonlocal pos
            value=0
            for _ in range(4):
                if pos>=end:raise ValueError("Truncated MIDI variable-length number")
                byte=data[pos];pos+=1;value=(value<<7)|(byte&127)
                if not byte&128:return value
            raise ValueError("Invalid MIDI variable-length number")
        def close(ch,pitch,start,velocity,at):
            nonlocal total_notes
            duration=max(1,at-start)/division
            channels[ch].append({"quarter":start/division,"duration":duration,"notes":[{"midi":pitch,"duration":duration}]})
            total_notes+=1
            if total_notes>MAX_NOTES:raise ValueError("MIDI exceeds 20,000 pitches; split the file")
        while pos<end:
            tick+=vlq()
            if tick/division>8192:raise ValueError("MIDI timeline exceeds 8192 quarters")
            if pos>=end:raise ValueError("Truncated MIDI event")
            byte=data[pos]
            if byte&128:pos+=1;event=byte
            elif status is not None:event=status
            else:raise ValueError("MIDI running status has no preceding channel event")
            if event==0xff:
                status=None
                if pos>=end:raise ValueError("Truncated MIDI meta-event")
                meta=data[pos];pos+=1;n=vlq()
                if pos+n>end:raise ValueError("Truncated MIDI metadata")
                value=data[pos:pos+n];pos+=n
                if meta==3:name_track=value.decode("utf-8","replace")[:120]
                elif meta==0x51:
                    if n!=3 or not int.from_bytes(value,"big"):raise ValueError("Invalid MIDI tempo")
                    bpm=60000000/int.from_bytes(value,"big")
                    if not 10<=bpm<=600:raise ValueError("MIDI tempo is outside supported source bounds")
                    tempos.append({"quarter":tick/division,"bpm":bpm})
                    if len(tempos)>1024:raise ValueError("MIDI exceeds 1024 tempo markers")
                elif meta==0x58:
                    if n<2 or value[1]>6:raise ValueError("Invalid MIDI meter")
                    meters.append({"quarter":tick/division,"beats":value[0],"unit":1<<value[1]})
                    if len(meters)>512:raise ValueError("MIDI exceeds 512 meter markers")
                elif meta==0x2f:pos=end;break
                continue
            if event in (0xf0,0xf7):
                status=None;n=vlq()
                if pos+n>end:raise ValueError("Truncated MIDI system-exclusive event")
                pos+=n;ignored.add("System-exclusive/device-specific settings are not reproduced");continue
            if event>=0xf0:raise ValueError("Unsupported MIDI system event")
            status=event;kind=event&0xf0;ch=event&15;n=1 if kind in (0xc0,0xd0) else 2
            if pos+n>end or any(v>127 for v in data[pos:pos+n]):raise ValueError("Invalid MIDI channel data")
            values=data[pos:pos+n];pos+=n;a=values[0];b=values[1] if n==2 else 0
            if kind==0x90 and b:
                note_ons+=1
                if note_ons>MAX_NOTES:raise ValueError("MIDI exceeds 20,000 note-on messages; split the file")
                notes.setdefault((ch,a),collections.deque()).append((tick,b))
            elif kind==0x80 or (kind==0x90 and not b):
                active=notes.get((ch,a))
                if active:
                    start,velocity=active.popleft()
                    if pedal.get(ch):held.setdefault(ch,[]).append((a,start,velocity))
                    else:close(ch,a,start,velocity,tick)
                else:ignored.add("Unmatched note-off messages were ignored")
            elif kind==0xc0:programs.setdefault(ch,a)
            elif kind==0xb0 and a==64:
                pedal[ch]=b>=64
                if not pedal[ch]:
                    for pitch,start,velocity in held.pop(ch,[]):close(ch,pitch,start,velocity,tick)
            elif kind==0xb0 and a in (120,123):
                for (channel,pitch),queue in notes.items():
                    if channel==ch:
                        while queue:
                            start,velocity=queue.popleft()
                            if a==123 and pedal.get(ch):held.setdefault(ch,[]).append((pitch,start,velocity))
                            else:close(ch,pitch,start,velocity,tick)
                if a==120 or not pedal.get(ch):
                    for pitch,start,velocity in held.pop(ch,[]):close(ch,pitch,start,velocity,tick)
            elif kind in (0xe0,0xa0,0xd0):ignored.add("Pitch bends, pressure and expressive MIDI modulation are not graded or synthesized")
            elif kind==0xb0:ignored.add("MIDI mixer/effect controllers are not reproduced; sustain pedal is retained as duration")
        pos=end
        for (ch,pitch),queue in notes.items():
            while queue:
                start,velocity=queue.popleft();close(ch,pitch,start,velocity,max(tick,start+division//4));ignored.add("Dangling notes were closed at track end")
        for ch,items in held.items():
            for pitch,start,velocity in items:close(ch,pitch,start,velocity,max(tick,start+division//4))
        for ch,events in channels.items():
            # Exact tick onsets become chord groups; rolled notes retain their timing.
            grouped={}
            for event in events:
                q=event["quarter"]
                if q not in grouped:grouped[q]=event
                else:grouped[q]["notes"]+=event["notes"];grouped[q]["duration"]=max(grouped[q]["duration"],event["duration"])
            tracks.append({"id":f"t{ti}c{ch}","name":name_track+f" · channel {ch+1}","program":programs.get(ch,0),"percussion":ch==9,"courses":[],"capo":0,"events":list(grouped.values())})
    warnings+=sorted(ignored)
    warnings.append("Velocity, instrument changes, key spelling and engraving are simplified; the training guide does not reproduce original instrument sounds")
    warnings.append("MIDI has sounding pitches, not verified guitar fingering; tuning and suggested positions need review")
    return canonical({"schema":"pigts-score-v1","title":Path(name).stem,"format":"MIDI "+str(fmt),"sourceName":name,"tracks":tracks,"tempos":tempos,"meters":meters,"warnings":warnings})


class Library:
    def __init__(self,data,runtime):
        self.folder=data/"repertoire";self.folder.mkdir(parents=True,exist_ok=True)
        self.runtime=runtime;self.upload=None;self.last_import=None;self.cache=None
        self.index=data/"repertoire-index.json"
        existing={p.stem for p in self.folder.glob("*.json")}
        if not existing:self.cache=[]
        elif self.index.is_file() and not self.index.is_symlink() and self.index.stat().st_size<=256*1024:
            try:
                rows=json.loads(self.index.read_text(encoding="utf-8"))
                if isinstance(rows,list) and len(rows)<=64 and {r["id"] for r in rows}==existing and all(isinstance(r.get("title"),str) and isinstance(r.get("format"),str) and type(r.get("tracks")) is int and type(r.get("bars")) is int for r in rows):
                    for row in rows:self.path(row["id"])
                    self.cache=rows
            except (ValueError,TypeError,KeyError,AttributeError):pass
    def save_index(self):
        if self.cache is not None:
            temporary=self.index.with_suffix(".pending");temporary.write_text(json.dumps(self.cache,allow_nan=False,ensure_ascii=False),encoding="utf-8");temporary.replace(self.index)
    def path(self,ident):
        if not isinstance(ident,str) or not re.fullmatch(r"[a-f0-9]{24}",ident):raise ValueError("Invalid repertoire id")
        return self.folder/(ident+".json")
    def add(self,score):
        score=canonical(score);raw=json.dumps(score,ensure_ascii=False,separators=(",",":"),allow_nan=False).encode()
        if len(raw)>FILE_LIMIT:raise ValueError("Normalized score exceeds 4 MiB")
        ident=hashlib.sha256(raw).hexdigest()[:24];path=self.path(ident)
        if path.is_symlink():raise ValueError("Practice copies cannot be symlinks")
        if not path.exists() and len(list(self.folder.glob("*.json")))>=64:raise ValueError("Repertoire holds 64 practice copies; remove one before importing")
        if not path.exists():
            temporary=path.with_suffix(".pending");temporary.write_bytes(raw);temporary.replace(path)
        if self.cache is not None:
            self.cache=[r for r in self.cache if r["id"]!=ident]+[{"id":ident,"title":score["title"],"format":score["format"],"tracks":len(score["tracks"]),"bars":len(score["bars"])}]
            self.save_index()
        return {"id":ident,"title":score["title"],"warnings":score["warnings"]}
    def get(self,ident):
        path=self.path(ident)
        if path.is_symlink() or not path.is_file() or path.stat().st_size>FILE_LIMIT:raise ValueError("Repertoire piece not found")
        return json.loads(path.read_text(encoding="utf-8"))
    def summary(self,ident,score):
        return {"id":ident,**{k:score[k] for k in ("title","artist","format","warnings","rights","bars","tempos","meters","endQuarter","sourceName")},
            "tracks":[{**{k:t[k] for k in ("id","name","courses","capo","percussion","program")},"events":len(t["events"]),"pitches":sum(len(e["notes"]) for e in t["events"])} for t in score["tracks"]]}
    def listing(self):
        if self.cache is not None:return self.cache
        rows=[]
        for path in sorted(self.folder.glob("*.json"))[:64]:
            try:
                s=self.get(path.stem);rows.append({"id":path.stem,"title":s["title"],"format":s["format"],"tracks":len(s["tracks"]),"bars":len(s["bars"])})
            except (ValueError,OSError,KeyError):continue
        self.cache=rows;self.save_index()
        return rows
    def delete(self,ident):
        self.path(ident).unlink()
        if self.cache is not None:self.cache=[r for r in self.cache if r["id"]!=ident];self.save_index()
    def begin(self,payload,profile):
        size=integer(payload.get("size"),1,FILE_LIMIT,"upload size")
        kind=payload.get("kind")
        if kind not in ("midi","gp"):raise ValueError("Choose MIDI or normalized Guitar Pro input")
        self.cancel()
        token=uuid.uuid4().hex;path=self.runtime/("score-"+token+".upload")
        path.write_bytes(b"");self.upload={"id":token,"path":path,"kind":kind,"size":size,"offset":0,"name":text(payload.get("name"),160),"profile":profile,"updated":time.monotonic()}
        return {"id":token,"offset":0}
    def cancel(self,token=None):
        if self.upload and (token is None or token==self.upload["id"]):
            self.upload["path"].unlink(missing_ok=True);self.upload=None
    def chunk(self,payload,profile):
        upload=self.upload
        if not upload or payload.get("id")!=upload["id"] or upload["profile"]!=profile:raise ValueError("This import is no longer active for this player")
        try:data=base64.b64decode(payload.get("data",""),validate=True)
        except (ValueError,TypeError):raise ValueError("Invalid upload chunk")
        if not 1<=len(data)<=65536:raise ValueError("Upload chunks must contain 1–65536 bytes")
        offset=integer(payload.get("offset"),0,FILE_LIMIT,"upload offset")
        if offset<upload["offset"]:
            with upload["path"].open("rb") as f:f.seek(offset);previous=f.read(len(data))
            if previous==data and offset+len(data)<=upload["offset"]:
                upload["updated"]=time.monotonic();return {"id":upload["id"],"offset":upload["offset"]}
        if offset!=upload["offset"] or offset+len(data)>upload["size"]:raise ValueError("Import chunk is out of order or exceeds its declared size")
        with upload["path"].open("ab") as f:f.write(data)
        upload["offset"]+=len(data);upload["updated"]=time.monotonic()
        return {"id":upload["id"],"offset":upload["offset"]}
    def finish(self,payload,profile):
        if self.last_import and payload.get("id")==self.last_import["token"] and profile==self.last_import["profile"]:return self.last_import["result"]
        u=self.upload
        if not u or payload.get("id")!=u["id"] or u["profile"]!=profile or u["offset"]!=u["size"]:raise ValueError("The import is incomplete or belongs to another player")
        raw=u["path"].read_bytes()
        if u["kind"]=="midi":score=midi(raw,u["name"])
        else:
            try:score=json.loads(raw.decode("utf-8"))
            except (ValueError,UnicodeError):raise ValueError("Invalid normalized Guitar Pro score")
            if not isinstance(score,dict):raise ValueError("Invalid normalized score")
            score["sourceName"]=u["name"]
        result=self.add(score);self.last_import={"token":u["id"],"profile":profile,"result":result};self.cancel();return result
    def tick(self):
        if self.upload and time.monotonic()-self.upload["updated"]>300:self.cancel()
