/* Original MIDI-note-driven plucked-string previews. No sample assets or external code. */
(() => {
    "use strict";
    const contexts=new WeakMap();
    function buildString(sampleRate,frequency,instrument,sustainMs){
        if(!Number.isFinite(sampleRate)||sampleRate<8000||sampleRate>192000||!Number.isFinite(frequency)||frequency<20||frequency>Math.min(4000,sampleRate*.4))throw Error("Preview pitch is outside the supported range");
        const seconds=Math.max(.5,Math.min(3,Number(sustainMs)/1000||1.8)),period=sampleRate/frequency,delay=Math.floor(period-.5),fraction=period-.5-delay;
        const samples=new Float32Array(Math.ceil((seconds+.25)*sampleRate)),seedLength=delay+2,pluck=instrument==="clean"?.31:.18;
        let random=(Math.round(frequency*131)^Math.round(sampleRate)^0x6d2b79f5)>>>0,mean=0;
        for(let i=0;i<seedLength;i++){
            random=(Math.imul(random,1664525)+1013904223)>>>0;
            const t=(i/period)%1,shape=t<pluck?t/pluck:(1-t)/(1-pluck),noise=random/4294967296*2-1;
            samples[i]=.72*(shape-.5)+noise*(instrument==="clean"?.08:.16);mean+=samples[i];
        }
        mean/=seedLength;for(let i=0;i<seedLength;i++)samples[i]-=mean;
        // Fractional-period recurrence includes the half-sample averaging-filter delay.
        const loss=Math.exp(-3/(frequency*seconds));
        for(let i=seedLength;i<samples.length;i++){
            const first=samples[i-delay]*(1-fraction)+samples[i-delay-1]*fraction;
            const second=samples[i-delay-1]*(1-fraction)+samples[i-delay-2]*fraction;
            samples[i]=(first+second)*.5*loss;
        }
        let peak=0,power=0;const window=Math.min(samples.length,Math.floor(sampleRate*.2));
        for(let i=0;i<samples.length;i++){peak=Math.max(peak,Math.abs(samples[i]));if(i<window)power+=samples[i]*samples[i];}
        const normalization=Math.min(6,.12/Math.max(.0001,Math.sqrt(power/window)),.85/Math.max(.0001,peak));
        for(let i=0;i<samples.length;i++)samples[i]*=normalization*Math.min(1,i/(sampleRate*.0015));
        return samples;
    }
    function contextState(context){
        if(contexts.has(context))return contexts.get(context);
        const limiter=context.createDynamicsCompressor();limiter.threshold.value=-9;limiter.knee.value=5;limiter.ratio.value=8;limiter.attack.value=.002;limiter.release.value=.15;limiter.connect(context.destination);
        const state={cache:new Map(),voices:new Set(),limiter};contexts.set(context,state);return state;
    }
    function play(context,midi,when,duration,prefs={},reference=440){
        const frequency=reference*2**((midi-69)/12);if(!Number.isFinite(frequency)||frequency<20||frequency>Math.min(4000,context.sampleRate*.4))return null;
        const instrument=["acoustic","clean","reference"].includes(prefs.previewInstrument)?prefs.previewInstrument:"acoustic",sustain=Math.max(500,Math.min(3000,prefs.previewSustainMs||1800)),volume=Math.max(0,Math.min(100,prefs.previewVolume??65))/100;
        if(volume===0)return null;
        const state=contextState(context),start=Math.max(context.currentTime,when),gate=Math.max(.08,Math.min(sustain/1000,duration??sustain/1000)),release=instrument==="reference"?.06:.2,gain=context.createGain();
        let source,filter=null,body=null;
        if(instrument==="reference"){source=context.createOscillator();source.type="sine";source.frequency.value=frequency;source.connect(gain);}
        else{
            const key=[context.sampleRate,frequency.toFixed(5),instrument,sustain].join(":");let buffer=state.cache.get(key);
            if(!buffer){const data=buildString(context.sampleRate,frequency,instrument,sustain);buffer=context.createBuffer(1,data.length,context.sampleRate);buffer.getChannelData(0).set(data);state.cache.set(key,buffer);if(state.cache.size>24)state.cache.delete(state.cache.keys().next().value);}
            else{state.cache.delete(key);state.cache.set(key,buffer);}
            source=context.createBufferSource();source.buffer=buffer;
            filter=context.createBiquadFilter();filter.type="lowpass";filter.frequency.value=Math.min(context.sampleRate*.45,instrument==="clean"?3200:6500);filter.Q.value=.65;
            body=context.createBiquadFilter();body.type="peaking";body.frequency.value=instrument==="clean"?750:210;body.Q.value=.8;body.gain.value=instrument==="clean"?1:3;
            source.connect(filter);filter.connect(body);body.connect(gain);
        }
        gain.gain.setValueAtTime(0,start);gain.gain.linearRampToValueAtTime((instrument==="reference"?.1:.4)*volume,start+.004);gain.gain.setValueAtTime((instrument==="reference"?.1:.4)*volume,start+gate);gain.gain.exponentialRampToValueAtTime(.00001,start+gate+release);gain.connect(state.limiter);
        while(state.voices.size>=12){const old=state.voices.values().next().value;state.voices.delete(old);try{old.stop();}catch{}}
        state.voices.add(source);
        source.addEventListener("ended",()=>{state.voices.delete(source);source.disconnect();filter?.disconnect();body?.disconnect();gain.disconnect();},{once:true});
        source.start(start);source.stop(start+gate+release+.02);return source;
    }
    globalThis.pigtsGuitarVoice=Object.freeze({play,buildString});
})();
