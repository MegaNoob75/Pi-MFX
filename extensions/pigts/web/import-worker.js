/* alphaTab is used only in this disposable, offline import worker. */
"use strict";
function preflight(bytes) {
    if(bytes.byteLength>4*1024*1024)throw Error("Choose a file up to 4 MiB.");
    const a=new Uint8Array(bytes),v=new DataView(bytes);
    if(a[0]===80&&a[1]===75){
        let end=-1;
        for(let i=a.length-22;i>=Math.max(0,a.length-65557);i--)if(v.getUint32(i,true)===0x06054b50){end=i;break;}
        if(end<0)throw Error("Invalid Guitar Pro ZIP container.");
        const count=v.getUint16(end+10,true);let p=v.getUint32(end+16,true),total=0;
        if(count>256||count===65535)throw Error("Guitar Pro container is too large.");
        for(let i=0;i<count;i++){
            if(p+46>a.length||v.getUint32(p,true)!==0x02014b50)throw Error("Invalid ZIP directory.");
            const size=v.getUint32(p+24,true);total+=size;
            if(v.getUint16(p+8,true)&1||size===0xffffffff||total>8*1024*1024)throw Error("Encrypted or oversized Guitar Pro container.");
            p+=46+v.getUint16(p+28,true)+v.getUint16(p+30,true)+v.getUint16(p+32,true);
        }
    }else if(a.length>=8&&String.fromCharCode(...a.slice(0,4))==="BCFZ"&&v.getUint32(4,true)>8*1024*1024)throw Error("GPX decompression exceeds 8 MiB.");
}
self.onmessage=event=>{
    try{
        const {bytes,name}=event.data;preflight(bytes);
        importScripts("/api/extensions/asset?path=web/alphaTab.min.js");
        const settings=new alphaTab.Settings(),score=alphaTab.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(bytes),settings);
        if(score.masterBars.length>2048||score.tracks.length>32)throw Error("Split this score into smaller files (2048 bars / 32 tracks).");
        let sourceNotes=0,sourceBeats=0;for(const t of score.tracks)for(const s of t.staves)for(const b of s.bars)for(const v of b.voices)for(const beat of v.beats){sourceNotes+=beat.notes.length;if(++sourceBeats>24000||sourceNotes>20000)throw Error("Split this score before importing (20,000 pitches / 24,000 source beats).");}
        // The public MIDI generator resolves repeats, endings and playback directions.
        let emittedNotes=0,handlerCalls=0,expandedBars=0;
        const handler={};for(const method of ["addBend","addControlChange","addNote","addNoteBend","addProgramChange","addRest","addTempo","addTickShift","addTimeSignature","finishTrack"])handler[method]=()=>{if(++handlerCalls>250000||method==="addNote"&&++emittedNotes>20000)throw Error("Expanded score is too large; split it before importing.");};
        const generator=new alphaTab.midi.MidiFileGenerator(score,settings,handler);
        const addBar=generator.tickLookup.addMasterBar.bind(generator.tickLookup);
        generator.tickLookup.addMasterBar=bar=>{if(++expandedBars>2048)throw Error("Expanded playback exceeds 2048 bars.");addBar(bar);};
        generator.generate();
        const order=generator.tickLookup.masterBars;
        if(!order.length||order.length>2048)throw Error("Expanded playback exceeds 2048 bars.");
        const bars=[],tempos=[],meters=[],warnings=new Set(["Tab and staff are training views, not a full engraving. String/fret identity cannot be verified from a mono guitar input.","Dynamics, bends, slides, articulations, effects and instrument sounds are annotations, not reproduced or technique-graded."]);
        let quarter=0,eventsCount=0,notesCount=0;
        for(const entry of order){const b=entry.masterBar,duration=(entry.end-entry.start)/960;
            bars.push({quarter,duration,source:b.index+1,beats:b.timeSignatureNumerator,unit:b.timeSignatureDenominator});
            const meter={quarter,beats:b.timeSignatureNumerator,unit:b.timeSignatureDenominator},last=meters[meters.length-1];if(!last||last.beats!==meter.beats||last.unit!==meter.unit)meters.push(meter);
            for(const tempo of entry.tempoChanges)if(!tempos.length||tempos[tempos.length-1].bpm!==tempo.tempo)tempos.push({quarter:quarter+(tempo.tick-entry.start)/960,bpm:tempo.tempo});
            quarter+=duration;
        }
        const tracks=[];
        for(const track of score.tracks)for(const staff of track.staves){
            if(tracks.length>=32)throw Error("Use a score with at most 32 staves.");
            const events=[];let at=0;
            for(let bi=0;bi<order.length;bi++){
                const entry=order[bi],bar=staff.bars[entry.masterBar.index],grouped=new Map();
                if(bar)for(const voice of bar.voices)for(const beat of voice.beats){
                    if(beat.isRest)continue;
                    const q=at+beat.playbackStart/960,notes=[];
                    for(const n of beat.notes){
                        if(n.isTieDestination||n.isDead){if(n.isDead)warnings.add("Dead-note strokes are omitted from pitch targets.");continue;}
                        let duration=beat.playbackDuration/960,next=n.tieDestination,links=0;
                        while(next&&links++<2048){duration+=next.beat.playbackDuration/960;next=next.tieDestination;}
                        const note={midi:n.realValue,duration:Math.max(1/960,Math.min(256,duration)),technique:n.harmonicType?"harmonic (sounding pitch)":n.hasBend?"bend annotation":n.slideOutType?"slide annotation":""};
                        if(n.string>0&&n.fret>=0){note.string=staff.tuning.length-n.string;note.fret=n.fret;}
                        notes.push(note);if(++notesCount>20000)throw Error("Score exceeds 20,000 pitches.");
                    }
                    if(!notes.length)continue;
                    if(grouped.has(q))grouped.get(q).notes.push(...notes);
                    else{grouped.set(q,{quarter:q,duration:Math.max(1/960,beat.playbackDuration/960),sourceBar:bar.index+1,notes});if(++eventsCount>12000)throw Error("Score exceeds 12,000 events.");}
                }
                events.push(...grouped.values());at+=bars[bi].duration;
            }
            if(events.length)tracks.push({id:`t${track.index}s${staff.index}`,name:`${track.name} · staff ${staff.index+1}`,courses:staff.tuning.map(n=>[n-staff.transpositionPitch]),capo:staff.capo,percussion:staff.isPercussion,program:track.playbackInfo.program,events});
        }
        const result={schema:"pigts-score-v1",title:score.title||name,artist:score.artist,rights:score.copyright,format:"Guitar Pro",sourceName:name,bars,tempos,meters,tracks,warnings:[...warnings]};
        const data=new TextEncoder().encode(JSON.stringify(result));
        if(data.length>4*1024*1024)throw Error("Normalized score exceeds 4 MiB; split it before importing.");
        self.postMessage({bytes:data.buffer},[data.buffer]);
    }catch(error){self.postMessage({error:error.message||"Could not import this Guitar Pro file."});}
};
