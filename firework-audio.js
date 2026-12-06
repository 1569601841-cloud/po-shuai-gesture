// Real CC0 recordings. Provenance is in sound-credits.json.
window.fireworkAudio = (function() {
  let context, master, compressor;
  const buffers = {};
  const active = [];
  let bag = [], last = -1;
  function volume(distance) {
    const height = Math.max(0, Math.min(1, (Number(distance) || 0) / 500));
    return 0.18 + 0.57 * Math.pow(height, 0.7);
  }
  let buffersBuilt = false;
  let watch = null;
  function buildBuffers() {
    if (buffersBuilt || !context || !window.fireworkSamples) return;
    buffersBuilt = true;
    window.fireworkSamples.forEach(function(item) {
      const raw = atob(item.pcm);
      const b = context.createBuffer(1, raw.length / 2, item.rate);
      const values = b.getChannelData(0);
      for (let i = 0; i < values.length; i++) {
        let n = raw.charCodeAt(i*2) | (raw.charCodeAt(i*2+1) << 8);
        if (n >= 32768) n -= 65536;
        values[i] = n / 32768;
      }
      buffers[item.name] = b;
    });
    if (watch) { clearInterval(watch); watch = null; }
  }

  function unlock() {
    try {
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return;
      if (!context) {
        context = new C();
        master = context.createGain(); master.gain.value = 0.7;
        compressor = context.createDynamicsCompressor();
        compressor.threshold.value = -12; compressor.knee.value = 12;
        compressor.ratio.value = 8; compressor.attack.value = 0.003;
        compressor.release.value = 0.16;
        master.connect(compressor); compressor.connect(context.destination);
        buildBuffers();
        if (!buffersBuilt && !watch) {
          // 音效数据是异步加载的，还没到就等它
          watch = setInterval(buildBuffers, 400);
          setTimeout(function () { if (watch) { clearInterval(watch); watch = null; } }, 90000);
        }
      }
      if (context.state !== 'running') {
        const result = context.resume();
        if (result && result.catch) result.catch(function() {});
      }
      const silent = context.createBufferSource();
      silent.buffer = context.createBuffer(1, 1, context.sampleRate);
      silent.connect(master);
      silent.onended = function() { silent.disconnect(); };
      silent.start();
    } catch (_) { /* Sound is optional; never block visuals. */ }
  }
  function nextBurst() {
    if (!bag.length) {
      bag = [0,1,2];
      for (let i=bag.length-1;i>0;i--) {
        const j=Math.floor(Math.random()*(i+1));
        const temp=bag[i];bag[i]=bag[j];bag[j]=temp;
      }
      if (bag[bag.length-1]===last) {
        const temp=bag[0];bag[0]=bag[bag.length-1];bag[bag.length-1]=temp;
      }
    }
    last=bag.pop(); return 'burst'+(last+1);
  }
  function start(name, level, loop) {
    if (!context || context.state!=='running' || !buffers[name] || document.hidden) return null;
    try {
      if (active.length>=12) active[0].stop();
      const source=context.createBufferSource(), gain=context.createGain();
      source.buffer=buffers[name]; source.loop=!!loop;
      if (loop) { source.loopStart=0.18;source.loopEnd=0.88; }
      gain.gain.setValueAtTime(0,context.currentTime);
      gain.gain.linearRampToValueAtTime(level,context.currentTime+(loop?0.025:0.002));
      source.connect(gain);gain.connect(master);
      let stopped=false;
      const voice={ stop:function() {
        if(stopped)return; stopped=true;
        const i=active.indexOf(voice);if(i>=0)active.splice(i,1);
        try {
          const now=context.currentTime;
          gain.gain.cancelScheduledValues(now);
          gain.gain.setValueAtTime(gain.gain.value,now);
          gain.gain.linearRampToValueAtTime(0,now+0.025);
          source.stop(now+0.03);
        } catch (_) {}
      }};
      source.onended=function() {
        const i=active.indexOf(voice);if(i>=0)active.splice(i,1);
        source.disconnect();gain.disconnect();
      };
      active.push(voice);source.start();return voice;
    } catch (_) { return null; }
  }
  function falling(distance) { return start('whistle',volume(distance)*0.35,true); }
  function impact(distance,voice) {
    if(voice)voice.stop();
    return start(nextBurst(),volume(distance),false);
  }
  document.addEventListener('visibilitychange',function() {
    if(!document.hidden || !context)return;
    active.slice().forEach(function(v){v.stop();});
    try { const p=context.suspend();if(p&&p.catch)p.catch(function(){}); } catch(_){}
  });
  return {unlock:unlock,falling:falling,impact:impact,volumeForHeight:volume};
}());
