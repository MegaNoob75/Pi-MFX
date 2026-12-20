/* Live playing feedback is independent of the selected board/lane view. */
(() => {
    "use strict";
    const names=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
    function describe(d={},context={}){
        if(d.clipped)return {kind:"warning",value:"Input too loud",detail:"Lower the input gain"};
        const display=d.display||{},note="note" in display?display.note:(d.valid?d:null),chord="chord" in display?display.chord:d.chord?.identification;
        const target=context.target,preferNote=target?(target.targetKind||"note")!=="chord":context.mode==="pitch";
        const suffix=display.held?(display.fading?"Fading · last confirmed reading":"Last confirmed reading"):"";
        if(!preferNote&&chord?.resolved&&chord?.tonesStable){
            const pcs=chord.pitchClasses||[],expected=target?.chordNotes||target?.positions?.map(p=>p.midi)||[];
            const matches=expected.length&&new Set(expected.map(n=>n%12)).size===pcs.length&&expected.every(n=>pcs.includes(n%12));
            const targetName=matches&&typeof target?.chord==="string"?target.chord:null;
            return {kind:"chord",value:targetName||chord.name||"Chord tones: "+pcs.map(pc=>names[pc]).join(" · "),
                    detail:[suffix,!targetName&&!chord.name?"These tones have more than one chord name":"",pcs.map(pc=>names[pc]).join(" · ")].filter(Boolean).join(" · ")};
        }
        if(note&&Number.isFinite(note.midiFloat)){
            const midi=Math.round(note.midiFloat),position="string" in display?display.string:d.stringDetection;
            return {kind:"note",value:note.note&&note.note!=="—"?note.note:names[((midi%12)+12)%12]+(Math.floor(midi/12)-1),
                    detail:[position?.certain?`String ${position.string} · ${position.fret===0?"OPEN":"fret "+position.fret}`:"String uncertain",suffix].filter(Boolean).join(" · ")};
        }
        return {kind:"waiting",value:"—",detail:"Play a note or the requested chord"};
    }
    window.pigtsLiveReading={describe};
    function mount(){
        const bridge=window.pigtsSetupBridge,pages=window.pigtsPages;if(!bridge||!pages)return;
        let snapshot=bridge.getState(),session=snapshot?.practice,lastReading=null,lastAt=0,lastAttack=null,flash=null;
        const cards=[];
        for(const pageId of ["practice","harmony","repertoire"]){
            const card=document.createElement("section");card.className="card live-playing";
            card.innerHTML='<div><span class="eyebrow">YOU PLAYED</span><strong class="live-playing-value">—</strong><span class="live-playing-detail">Play your guitar</span></div><span class="live-playing-attack" aria-hidden="true">●</span>';
            card.setAttribute("aria-live","polite");card.setAttribute("aria-atomic","true");
            pages.page(pageId).querySelector(".training-runbar")?.after(card);
            cards.push({pageId,card,value:card.querySelector(".live-playing-value"),detail:card.querySelector(".live-playing-detail")});
        }
        function take(next){if(!next){session=null;return;}const previous=session;session={...next,plan:next.plan||(previous?.id===next.id?previous.plan:null)};}
        function render(){
            const fresh=performance.now()-lastAt<500,d=fresh?lastReading||{}:{};
            const target=session?.active&&session.mode!=="free"?(session.plan?.steps[session.index]||session.target):null;
            const result=describe(d,{target,mode:snapshot?.detectorConfig?.mode||"pitch"});
            for(const item of cards){if(item.pageId!==pages.current())continue;
                if(item.value.textContent!==result.value)item.value.textContent=result.value;
                if(item.detail.textContent!==result.detail)item.detail.textContent=result.detail;
                item.card.dataset.kind=result.kind;
            }
        }
        window.addEventListener("pigts:state",e=>{snapshot=e.detail;take(snapshot.practice);lastReading=snapshot.detection;lastAt=performance.now();render();});
        window.addEventListener("pigts:practice",e=>{take(e.detail.practice);render();});
        window.addEventListener("pigts:live",e=>{lastReading=e.detail.detection;lastAt=performance.now();
            const attack=lastReading.onsetCount;
            if(lastAttack!==null&&attack!==lastAttack){clearTimeout(flash);cards.forEach(c=>c.card.dataset.attack="true");flash=setTimeout(()=>cards.forEach(c=>c.card.dataset.attack="false"),120);}
            lastAttack=attack;render();
        });
        window.addEventListener("pigts:page",render);
        const timer=setInterval(render,250);
        window.addEventListener("pagehide",()=>{clearInterval(timer);clearTimeout(flash);});
        render();
    }
    if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",mount,{once:true});else mount();
})();
