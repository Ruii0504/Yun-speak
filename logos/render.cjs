const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const { convertSVGTextToPath, GlobalFonts } = require('@napi-rs/canvas');
const windowsDir = process.env.WINDIR || process.env.SystemRoot;
if (windowsDir) {
 GlobalFonts.registerFromPath(path.join(windowsDir, 'Fonts', 'arial.ttf'), 'Brand Sans');
 GlobalFonts.registerFromPath(path.join(windowsDir, 'Fonts', 'arialbd.ttf'), 'Brand Sans Bold');
}
const BLUE = '#2545FF';
const WHITE = '#FFFFFF';
const marks = [
  // 01: a restrained, open microphone, with a single airy curl.
  '<g fill="none" stroke="#FFFFFF" stroke-width="9.5" stroke-linecap="round" stroke-linejoin="round"><path d="M103 128V80c0-17 10-29 25-29s25 12 25 29v48c0 17-10 29-25 29s-25-12-25-29Z"/><path d="M76 122v9c0 32 22 54 52 54s52-22 52-54v-9M128 185v26M104 211h48"/><path d="M179 51c12 0 21 9 21 21"/></g>',
  // 02: a custom Q built around an audio signal.
  '<path fill="#FFFFFF" fill-rule="evenodd" d="M124 33C72 33 37 68 37 119s35 87 87 87c20 0 37-5 51-14l30 30c6 6 16 6 22 0s6-16 0-22l-30-30c9-14 14-31 14-51 0-51-35-86-87-86Zm0 33c32 0 54 21 54 53s-22 54-54 54-54-22-54-54 22-53 54-53Z"/><g fill="#FFFFFF"><rect x="96" y="106" width="12" height="27" rx="6"/><rect x="118" y="92" width="12" height="55" rx="6"/><rect x="140" y="102" width="12" height="35" rx="6"/></g>',
  // 03: the microphone is knocked out of a compact speech/document shape.
  '<path fill="#FFFFFF" d="M78 39h101c25 0 42 17 42 42v83c0 25-17 42-42 42h-68l-48 31v-33c-18-5-29-20-29-40V81c0-25 19-42 44-42Z"/><rect x="108" y="66" width="36" height="63" rx="18" fill="#2545FF"/><path d="M90 113v7c0 23 15 39 36 39s36-16 36-39v-7M126 159v15" fill="none" stroke="#2545FF" stroke-width="12" stroke-linecap="round"/><rect x="90" y="178" width="72" height="11" rx="5.5" fill="#2545FF"/>',
  // 04: precise, chamfered bars; a waveform with a compact diamond silhouette.
  '<g fill="#FFFFFF"><path d="M34 109l26-15v53l-26 15Z"/><path d="M75 82l26-15v107l-26 15Z"/><path d="M116 55l26-15v176l-26-15Z"/><path d="M157 67l26 15v107l-26-15Z"/><path d="M198 94l26 15v53l-26-15Z"/></g>',
  // 05: custom-drawn qingsay; the i is an actual tiny microphone.
  '<g fill="none" stroke="#FFFFFF" stroke-linecap="round" stroke-linejoin="round"><g stroke-width="12.5"><circle cx="33" cy="75" r="24"/><path d="M57 75v51M122 99V54M122 75c0-30 42-30 42 0v24"/><circle cx="205" cy="75" r="24"/><path d="M229 75v38c0 30-43 31-48 9M291 58c-16-14-42-5-42 8 0 10 11 11 24 13 24 3 27 20 5 24-10 2-20-1-27-7"/><circle cx="332" cy="75" r="24"/><path d="M356 54v45M382 54l18 35M417 54l-27 65c-4 8-11 12-17 10M88 89v10"/></g><rect x="81.5" y="43" width="13" height="29" rx="6.5" fill="#FFFFFF" stroke="none"/><path d="M72 67v6c0 10 6 16 16 16s16-6 16-16v-6" stroke-width="6.5"/></g>',
  // 06: a friendly, purpose-built microphone character.
  '<path fill="#FFFFFF" d="M128 39c29 0 47 21 47 49v49c0 29-18 49-47 49s-47-20-47-49V88c0-28 18-49 47-49Z"/><rect x="104" y="90" width="10" height="18" rx="5" fill="#2545FF"/><rect x="142" y="90" width="10" height="18" rx="5" fill="#2545FF"/><path d="M113 125c8 10 22 10 30 0" fill="none" stroke="#2545FF" stroke-width="7" stroke-linecap="round"/><path d="M57 127v12c0 43 28 70 71 70s71-27 71-70v-12M128 209v22M105 231h46" fill="none" stroke="#FFFFFF" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>'
];
const compactMark = '<g fill="none" stroke="#FFFFFF" stroke-linecap="round" stroke-linejoin="round"><circle cx="33" cy="75" r="24" stroke-width="12.5"/><path d="M57 75v51M88 89v10" stroke-width="12.5"/><rect x="81.5" y="43" width="13" height="29" rx="6.5" fill="#FFFFFF" stroke="none"/><path d="M72 67v6c0 10 6 16 16 16s16-6 16-16v-6" stroke-width="6.5"/></g>';
const configs = [
 {name:'QUIET LINE', style:'MINIMAL LINE', phrase:'A lighter way to speak.', x:300, y:528, size:282},
 {name:'SIGNAL Q', style:'MONOGRAM', phrase:'Your voice. Your signature.', x:900, y:528, size:278},
 {name:'CLEAR SPACE', style:'NEGATIVE SPACE', phrase:'Voice becomes clear text.', x:1500, y:528, size:274},
 {name:'VOICE GRID', style:'GEOMETRIC ORDER', phrase:'A signal, beautifully ordered.', x:300, y:1238, size:290},
 {name:'QINGSAY', style:'CUSTOM WORDMARK', phrase:'A name with a voice.', x:900, y:1238, size:438},
 {name:'LITTLE VOICE', style:'CHARACTER MARK', phrase:'A quiet companion for work.', x:1500, y:1238, size:274}
];
function text(content,x,y,size=16,opts={}) {
 const attrs = ['x="'+x+'"','y="'+y+'"','fill="#FFFFFF"','font-family="'+(opts.bold?'Brand Sans Bold':'Brand Sans')+'"','font-size="'+size+'"','text-anchor="'+(opts.anchor||'start')+'"','letter-spacing="'+(opts.tracking||0)+'"'];
 return '<text '+attrs.join(' ')+'>'+content+'</text>';
}
function mark(i,x,y,size) {
 const vb = i===4 ? '0 0 440 170' : '0 0 256 256';
 const h = i===4 ? size*170/440 : size;
 return '<svg x="'+(x-size/2)+'" y="'+(y-h/2)+'" width="'+size+'" height="'+h+'" viewBox="'+vb+'" overflow="visible">'+marks[i]+'</svg>';
}
let parts = [];
parts.push('<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="1800" viewBox="0 0 1800 1800"><title>Qingsay — Six Logo Directions</title><desc>Six original white logo concepts for a quiet AI voice input app, presented on blue in a three by two grid.</desc><rect width="1800" height="1800" fill="'+BLUE+'"/>');
parts.push(text('QINGSAY',72,100,38,{bold:true,tracking:5}));
parts.push(text('QUIET VOICE. CLEAR WORDS.',72,143,16,{tracking:2.2}));
parts.push(text('BRAND EXPLORATION',1728,96,13,{anchor:'end',tracking:2.6}));
parts.push(text('SIX DISTINCT DIRECTIONS',1728,132,13,{anchor:'end',tracking:2.2}));
parts.push('<g stroke="#FFFFFF" stroke-width="1" opacity="0.26"><path d="M72 201H1728M72 927H1728M72 1653H1728M600 242V1612M1200 242V1612"/></g>');
configs.forEach((c,i)=>{
 const top=i<3?265:991;
 parts.push(text(String(i+1).padStart(2,'0'),c.x-218,top,17,{bold:true,tracking:1}));
 parts.push(text(c.style,c.x+218,top,12,{anchor:'end',tracking:1.8}));
 parts.push(mark(i,c.x,c.y,c.size));
 // The wordmark itself occupies its own row in option 05.
 if(i!==4)parts.push(text('qingsay',c.x,c.y+180,32,{bold:true,anchor:'middle',tracking:-0.7}));
 else parts.push('<svg x="'+(c.x-29)+'" y="'+(c.y+131)+'" width="58" height="58" viewBox="0 25 112 112" overflow="hidden">'+compactMark+'</svg>');
 parts.push(text(c.name,c.x,c.y+233,17,{bold:true,anchor:'middle',tracking:2.6}));
 parts.push(text(c.phrase,c.x,c.y+270,15,{anchor:'middle',tracking:0.2}));
});
parts.push(text('SOFT INPUT. SHARP THINKING.',72,1720,13,{tracking:2.1}));
parts.push(text('QINGSAY / CONCEPTS 01–06',1728,1720,13,{anchor:'end',tracking:1.7}));
parts.push('</svg>');
const outDir = path.resolve(process.argv[2] || __dirname);
(async()=>{
 await fs.mkdir(outDir, { recursive: true });
 let svg = parts.join('\n');
 // Convert every label to paths so preview rendering never depends on a font installation.
 svg = convertSVGTextToPath(svg).toString();
 await sharp(Buffer.from(svg)).png().toFile(path.join(outDir,'qingsay-six-logo-concepts.png'));
 // Individual images also work as simple zoomable review assets.
 for(let i=0;i<marks.length;i++){
  const size=i===4?444:330;
  const s='<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="'+BLUE+'"/>'+mark(i,256,248,size)+'</svg>';
  await sharp(Buffer.from(s)).png().toFile(path.join(outDir,String(i+1).padStart(2,'0')+'-'+configs[i].name.toLowerCase().replaceAll(' ','-')+'.png'));
 }
 await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="#2545FF"/><svg x="100" y="100" width="312" height="312" viewBox="0 25 112 112" overflow="hidden">'+compactMark+'</svg></svg>')).png().toFile(path.join(outDir,'qingsay-wordmark-compact.png'));
 await fs.writeFile(path.join(outDir,'render-info.json'),JSON.stringify({width:1800,height:1800,background:BLUE,logo:WHITE,options:configs.map((c,i)=>({number:i+1,name:c.name,style:c.style}))},null,2));
 console.log(JSON.stringify({image:path.join(outDir,'qingsay-six-logo-concepts.png'),width:1800,height:1800,individuals:6},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
