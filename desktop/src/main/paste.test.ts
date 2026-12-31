import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state=vi.hoisted(()=>({clipboard:"before",sent:[] as unknown[],sentCount:4,onSendInput:null as null | ((inputs:unknown)=>void)}));
vi.mock("electron",()=>({clipboard:{readText:()=>state.clipboard,writeText:(value:string)=>{state.clipboard=value;},readImage:()=>({isEmpty:()=>true})}}));
vi.mock("koffi",()=>({default:{struct:(_name:unknown,shape?:unknown)=>shape??_name,array:()=>[],sizeof:()=>40,load:()=>({func:(signature:string)=>signature.includes("SendInput")?((_count:number,inputs:unknown)=>{state.sent.push(inputs);state.onSendInput?.(inputs);return state.sentCount;}):()=>0})}}));
import { copySelection, pasteText } from "./paste";
beforeEach(()=>{vi.useFakeTimers();state.clipboard="before";state.sent=[];state.sentCount=4;state.onSendInput=null;});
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
  it("invalidates stale paste restoration when copySelection runs within 350ms on the same text",async()=>{
    const pasting=pasteText("same text");
    await vi.advanceTimersByTimeAsync(60);
    expect(await pasting).toBe(true);
    // 100ms after paste, user selects the same text and triggers rewrite copySelection().
    await vi.advanceTimersByTimeAsync(100);
    state.onSendInput=()=>{state.clipboard="same text";};
    const copying=copySelection();
    // Advance through copySelection (60ms + 250ms = 310ms), crossing the old 350ms paste restore at t=410ms.
    await vi.advanceTimersByTimeAsync(310);
    expect(await copying).toBe("same text");
  });
  it("reports OS input rejection instead of claiming insertion",async()=>{
    state.sentCount=0;const pending=pasteText("result");const observed=expect(pending).rejects.toThrow("无法向目标窗口输入文字");await vi.advanceTimersByTimeAsync(60);await observed;
  });
});
