import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state=vi.hoisted(()=>({clipboard:"before",sent:[] as unknown[],sentCount:4}));
vi.mock("electron",()=>({clipboard:{readText:()=>state.clipboard,writeText:(value:string)=>{state.clipboard=value;},readImage:()=>({isEmpty:()=>true})}}));
vi.mock("koffi",()=>({default:{struct:(_name:unknown,shape?:unknown)=>shape??_name,array:()=>[],sizeof:()=>40,load:()=>({func:(signature:string)=>signature.includes("SendInput")?((_count:number,inputs:unknown)=>{state.sent.push(inputs);return state.sentCount;}):()=>0})}}));
import { pasteText } from "./paste";
beforeEach(()=>{vi.useFakeTimers();state.clipboard="before";state.sent=[];state.sentCount=4;});
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});
describe("guarded cursor insertion",()=>{
  it("rechecks the target immediately before OS input",async()=>{
    let allowed=true;const pending=pasteText("result",()=>allowed);allowed=false;
    await vi.advanceTimersByTimeAsync(60);expect(await pending).toBe(false);expect(state.sent).toHaveLength(0);expect(state.clipboard).toBe("result");
  });
  it("returns after input while clipboard restoration runs separately",async()=>{
    const pending=pasteText("result");await vi.advanceTimersByTimeAsync(60);expect(await pending).toBe(true);expect(state.sent).toHaveLength(1);expect(state.clipboard).toBe("result");
    await vi.advanceTimersByTimeAsync(350);expect(state.clipboard).toBe("before");
  });
  it("preserves a newer clipboard value",async()=>{
    const pending=pasteText("result");await vi.advanceTimersByTimeAsync(60);await pending;state.clipboard="new copy";await vi.advanceTimersByTimeAsync(350);expect(state.clipboard).toBe("new copy");
  });
  it("reports OS input rejection instead of claiming insertion",async()=>{
    state.sentCount=0;const pending=pasteText("result");const observed=expect(pending).rejects.toThrow("无法向目标窗口输入文字");await vi.advanceTimersByTimeAsync(60);await observed;
  });
});
