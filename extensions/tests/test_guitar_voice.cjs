/* Maintainer-run DSP checks on the Pi: no browser, samples, devices or dependencies. */
"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const sandbox={};vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../pigts/web/guitar-voice.js"),"utf8"),sandbox);
const voice=sandbox.pigtsGuitarVoice;
function rms(samples,from,to){let sum=0;for(let i=from;i<to;i++)sum+=samples[i]*samples[i];return Math.sqrt(sum/(to-from));}
function estimate(samples,rate,expected){
    const start=Math.floor(rate*.08),end=Math.floor(rate*.25),scores=new Map();
    function correlation(lag){if(scores.has(lag))return scores.get(lag);let cross=0,a=0,b=0;for(let i=start;i<end;i++){const x=samples[i],y=samples[i+lag];cross+=x*y;a+=x*x;b+=y*y;}const value=cross/Math.sqrt(Math.max(1e-20,a*b));scores.set(lag,value);return value;}
    const period=rate/expected;let best=Math.round(period);
    for(let lag=Math.max(2,Math.floor(period*.97));lag<=Math.ceil(period*1.03);lag++)if(correlation(lag)>correlation(best))best=lag;
    const left=correlation(best-1),middle=correlation(best),right=correlation(best+1),denominator=left-2*middle+right;
    const offset=Math.abs(denominator)>1e-12?Math.max(-.5,Math.min(.5,.5*(left-right)/denominator)):0;
    return rate/(best+offset);
}
for(const rate of [44100,48000])for(const instrument of ["acoustic","clean"])for(const frequency of [82.406889,110,196,329.627557,440,659.255114]){
    const samples=voice.buildString(rate,frequency,instrument,1800);
    assert.equal(samples.length,Math.ceil(2.05*rate));let peak=0;for(const x of samples){assert(Number.isFinite(x));peak=Math.max(peak,Math.abs(x));}assert(peak<=.851);
    const cents=1200*Math.log2(estimate(samples,rate,frequency)/frequency);assert(Math.abs(cents)<8,`${instrument} ${rate} Hz / ${frequency}: ${cents.toFixed(2)} cents`);
    assert(rms(samples,Math.floor(rate*1.4),Math.floor(rate*1.5))<rms(samples,Math.floor(rate*.05),Math.floor(rate*.15)),"String must decay naturally");
}
assert.throws(()=>voice.buildString(0,440,"acoustic",1800));assert.throws(()=>voice.buildString(48000,0,"acoustic",1800));
assert.equal(voice.play({sampleRate:48000},64,0,undefined,{previewVolume:0}),null);
const first=voice.buildString(48000,440,"acoustic",1800),second=voice.buildString(48000,440,"acoustic",1800),clean=voice.buildString(48000,440,"clean",1800);
assert.deepEqual(Array.from(first),Array.from(second));assert(first.some((x,i)=>Math.abs(x-clean[i])>.001));
console.log("Original guitar preview DSP checks passed");
