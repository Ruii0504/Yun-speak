import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";

function recorder() {
  const ts = createRequire(import.meta.url)("typescript") as typeof import("typescript");
  const source=ts.transpileModule(readFileSync(new URL("./recorder.ts",import.meta.url),"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const listeners=new Map<string,Function>();
  const track={stop:vi.fn()};
  const getUserMedia=vi.fn(async()=>({getTracks:()=>[track]}));
  let reply: ((channel:string)=>void)|null=null;
  const ipc={on:(name:string,listener:Function)=>listeners.set(name,listener),send:(channel:string)=>reply?.(channel)};
  const connection={connect:vi.fn(),disconnect:vi.fn()};
  class Context {
    audioWorklet={addModule:async()=>{}};
    destination={};
    createMediaStreamSource(){return connection;}
    createGain(){return {...connection,gain:{value:1}};}
    async resume(){} async close(){}
  }
  class Worklet {port={onmessage:null,close:vi.fn()};connect=vi.fn();disconnect=vi.fn();}
  runInNewContext(source,{exports:{},require:(name:string)=>name==="electron"?{ipcRenderer:ipc}:{connect:()=>({on:vi.fn(),write:vi.fn()})},process:{argv:[]},navigator:{mediaDevices:{getUserMedia}},AudioContext:Context,AudioWorkletNode:Worklet,URL:{createObjectURL:()=>"worklet",revokeObjectURL:vi.fn()},Blob:class{},Buffer,Int16Array,Math});
  const start=(quietMode:boolean)=>new Promise<string>(resolve=>{reply=resolve;listeners.get("recorder:start")!({}, {deviceId:"selected-mic",quietMode});});
  return {start,getUserMedia,track};
}

describe("microphone acquisition for quiet speech",()=>{
  it("requests quiet capture without browser denoising or automatic gain",async()=>{
    const r=recorder();expect(await r.start(true)).toBe("recorder:ready");
    expect(r.getUserMedia).toHaveBeenCalledExactlyOnceWith({audio:{channelCount:1,echoCancellation:true,noiseSuppression:false,autoGainControl:false,deviceId:{exact:"selected-mic"}}});
  });
  it("uses the same former quiet capture constraints for every desktop entry",async()=>{
    const r=recorder();expect(await r.start(false)).toBe("recorder:ready");
    expect(r.getUserMedia).toHaveBeenCalledExactlyOnceWith({audio:{channelCount:1,echoCancellation:true,noiseSuppression:false,autoGainControl:false,deviceId:{exact:"selected-mic"}}});
  });
  it("keeps the same device open when only the legacy quiet flag changes",async()=>{
    const r=recorder();await r.start(true);await r.start(false);
    expect(r.getUserMedia).toHaveBeenCalledTimes(1);expect(r.track.stop).not.toHaveBeenCalled();
  });
});
