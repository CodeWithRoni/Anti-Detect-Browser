'use strict';
const { isNoise, isReal, fingerprintDpr } = require('./fingerprint');
/**
 * Page-level fingerprint overrides applied via CDP
 * (Page.addScriptToEvaluateOnNewDocument) for settings the kernel has no
 * documented flag for: deviceMemory, media devices, speech voices,
 * doNotTrack, WebRTC-off, mobile navigator consistency, and the
 * per-profile window title / favicon taskbar indicator.
 *
 * Deliberately NOT faked here: deviceName and macAddress. No web API
 * exposes them; adding invented navigator properties would itself be a
 * fingerprint. They are store/overview-only fields.
 * Canvas/audio/fonts/clientRects/WebGL noise is kernel-side
 * (--disable-spoofing in launch.js), not JS — JS noise is detectable.
 */
function buildInjectScript(profile, { title = '', iconDataUri = '' } = {}) {
  const fp = profile.fingerprint || {};
  const parts = [];
  const dpr = fingerprintDpr(fp, 1);
  if (dpr !== 1) {
    // CDP device metrics (mobile) / --force-device-scale-factor
    // (desktop) set the real value; this keeps it consistent for any
    // page script that reads it before CDP metrics attach.
    parts.push(`try{Object.defineProperty(window,'devicePixelRatio',{get:()=>${dpr},configurable:true});}catch(e){}`);
  }
  // WebGL vendor/renderer preset. Upstream kernel removed
  // --fingerprint-gpu-vendor/renderer in Chrome 144 (README: use
  // --disable-spoofing=gpu to disable GPU spoofing instead), so the
  // preset is applied here via getParameter override — only when the
  // metadata surface is being spoofed (noise/spoof), never when the
  // user asked for the real GPU ('real' => kernel shows host GPU).
  if ((fp.webglVendor || fp.webglRenderer) && !isReal(fp.webglMetadata) && !isReal(fp.webgpu)) {
    const vendor = fp.webglVendor || '';
    const renderer = fp.webglRenderer || '';
    parts.push(`try{const V=${JSON.stringify(vendor)},R=${JSON.stringify(renderer)};for(const C of [window.WebGLRenderingContext,window.WebGL2RenderingContext]){if(!C)continue;const orig=C.prototype.getParameter;C.prototype.getParameter=function(p){if(p===37445&&V)return V;if(p===37446&&R)return R;return orig.call(this,p);};}}catch(e){}`);
  }
  if (fp.deviceMemory) {
    parts.push(`try{Object.defineProperty(navigator,'deviceMemory',{get:()=>${Math.min(8, Number(fp.deviceMemory))},configurable:true});}catch(e){}`);
  }
  // Mobile emulation consistency (iphone/android): CDP Emulation sets
  // metrics/touch/UA in main.js; navigator.platform/vendor/touch points
  // are aligned here because the desktop kernel reports host values.
  const fpPlatform = String(fp.platform || '').toLowerCase();
  if (fpPlatform === 'iphone' || fpPlatform === 'android') {
    const navPlatform = fpPlatform === 'iphone' ? 'iPhone' : 'Linux armv8l';
    const vendor = fpPlatform === 'iphone' ? 'Apple Computer, Inc.' : 'Google Inc.';
    parts.push(
      `try{Object.defineProperty(navigator,'platform',{get:()=>${JSON.stringify(navPlatform)},configurable:true});}catch(e){}`,
      `try{Object.defineProperty(navigator,'vendor',{get:()=>${JSON.stringify(vendor)},configurable:true});}catch(e){}`,
      `try{Object.defineProperty(navigator,'maxTouchPoints',{get:()=>5,configurable:true});}catch(e){}`,
    );
  }
  if (fp.doNotTrack === true) {
    parts.push(`try{Object.defineProperty(navigator,'doNotTrack',{get:()=>'1',configurable:true});}catch(e){}`);
  } else if (fp.doNotTrack === false && fp.doNotTrackExplicit) {
    parts.push(`try{Object.defineProperty(navigator,'doNotTrack',{get:()=>'0',configurable:true});}catch(e){}`);
  }
  if (String(fp.webrtc || '').toLowerCase() === 'disabled') {
    // Launch flags already block non-proxied UDP; removing the API is
    // what "WebRTC disabled" means in ixBrowser/AdsPower.
    parts.push(`try{for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCSessionDescription','RTCIceCandidate']){try{Object.defineProperty(window,k,{value:undefined,configurable:true,writable:true});}catch(e){}}}catch(e){}`);
  }
  if (isNoise(fp.mediaDevices)) {
    const devices = (fp.platform === 'macos' || fpPlatform === 'iphone')
      ? [{ deviceId: '', kind: 'audioinput', label: '', groupId: 'antidetect-audio' }, { deviceId: '', kind: 'videoinput', label: '', groupId: 'antidetect-video' }, { deviceId: '', kind: 'audiooutput', label: '', groupId: 'antidetect-audio' }]
      : [{ deviceId: 'default', kind: 'audioinput', label: '', groupId: 'antidetect-audio' }, { deviceId: '', kind: 'videoinput', label: '', groupId: 'antidetect-video' }, { deviceId: 'default', kind: 'audiooutput', label: '', groupId: 'antidetect-audio' }];
    parts.push(`try{if(navigator.mediaDevices){navigator.mediaDevices.enumerateDevices=()=>Promise.resolve(${JSON.stringify(devices)}.map(d=>({...d,toJSON(){return d}})));}}catch(e){}`);
  } else if (fp.mediaDevices === 'disabled') {
    parts.push(`try{if(navigator.mediaDevices){navigator.mediaDevices.enumerateDevices=()=>Promise.resolve([]);}}catch(e){}`);
  }
  if (isNoise(fp.voices)) {
    const voices = fpPlatform === 'iphone'
      ? [{ name: 'Samantha', lang: 'en-US', default: true }, { name: 'Daniel', lang: 'en-GB', default: false }]
      : fp.platform === 'macos'
        ? [{ name: 'Samantha', lang: 'en-US', default: true }, { name: 'Alex', lang: 'en-US', default: false }]
        : fpPlatform === 'android' || fp.platform === 'linux'
          ? [{ name: 'Google US English', lang: 'en-US', default: true }]
          : [{ name: 'Microsoft David - English (United States)', lang: 'en-US', default: true }, { name: 'Microsoft Zira - English (United States)', lang: 'en-US', default: false }];
    parts.push(`try{if(window.speechSynthesis){const v=${JSON.stringify(voices)}.map(o=>({...o,localService:true,voiceURI:o.name}));speechSynthesis.getVoices=()=>v;}}catch(e){}`);
  }
  if (title) {
    parts.push(`try{const T=${JSON.stringify(title)};const apply=()=>{if(!document.title.startsWith(T))document.title=T+(document.title?' — '+document.title.replace(/^AntiDetect Browser #\\d+ [^—]*— /,''):'');${iconDataUri ? `let l=document.querySelector('link[rel~="icon"]');if(!l){l=document.createElement('link');l.rel='icon';document.head&&document.head.appendChild(l);}l.href=${JSON.stringify(iconDataUri)};` : ''}};apply();new MutationObserver(apply).observe(document.documentElement,{subtree:true,childList:true,characterData:true});}catch(e){}`);
  }
  return parts.join('\n');
}
module.exports = { buildInjectScript };
