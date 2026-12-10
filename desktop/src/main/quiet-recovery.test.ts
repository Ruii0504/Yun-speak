import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModelHttpError } from "./model-transport";
import { enhanceQuietAudio, startQuietSession, type QuietAttempt } from "./quiet-audio";
import type { DoubaoSession } from "./doubao";
const raw = Int16Array.from({length:16000},(_,i)=>Math.round(100*Math.sin(i/3)));
function provider(replies: Array<string | Error | "stall">) {
  const sessions: Array<{ frames: Int16Array[]; cancel: ReturnType<typeof vi.fn> }> = [];
  const open = vi.fn(async (): Promise<DoubaoSession> => {
    const frames: Int16Array[] = [], cancel = vi.fn(); sessions.push({frames,cancel});
    const reply = replies.shift();
    return { pushPcm: f => frames.push(f.slice()), cancel, finish: async () => {
      if (reply === "stall") return new Promise<string>(() => {});
      if (reply instanceof Error) throw reply;
      return reply ?? "";
    } };
  });
  return {open,sessions};
}
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(1000);});
afterEach(()=>vi.useRealTimers());
describe("bounded quiet recognition recovery",()=>{
  it("recovers an empty or punctuation-only result once using untouched raw PCM",async()=>{
    for(const empty of ["", "。！"]) {
      const p=provider([empty,"恢复结果"]), attempts:QuietAttempt[]=[];
      const q=startQuietSession(p.open,undefined,{onAttempt:s=>attempts.push(s)});q.pushPcm(raw);
      expect(await q.finish()).toBe("恢复结果");expect(p.open).toHaveBeenCalledTimes(2);
      expect(p.sessions[1]!.frames[0]).toEqual(raw);expect(attempts.map(s=>s.outcome)).toEqual(["empty","text"]);
    }
  });
  it("does not infer missing speech from a short nonempty result",async()=>{
    const p=provider(["我","更长的候选"]), q=startQuietSession(p.open);q.pushPcm(raw);
    expect(await q.finish()).toBe("我");expect(p.open).toHaveBeenCalledOnce();
  });
  it("retries transient failures with the same processing",async()=>{
    const p=provider([new ModelHttpError(503,"unavailable"),"成功"]),q=startQuietSession(p.open);q.pushPcm(raw);
    expect(await q.finish()).toBe("成功");expect(p.sessions[0]!.frames).toEqual(p.sessions[1]!.frames);
  });
  it.each([400,401,403,429])("does not automatically repeat HTTP %s",async status=>{
    const p=provider([new ModelHttpError(status,"rejected")]),q=startQuietSession(p.open);q.pushPcm(raw);
    await expect(q.finish()).rejects.toThrow("HTTP "+status);expect(p.open).toHaveBeenCalledOnce();
  });
  it("uses a single shared deadline, including time already spent draining",async()=>{
    const p=provider(["stall","stall"]),q=startQuietSession(p.open,undefined,{deadlineAt:()=>28500});q.pushPcm(raw);
    const result=q.finish().catch(e=>e);await vi.advanceTimersByTimeAsync(20000);
    expect(p.open).toHaveBeenCalledTimes(2);expect(p.sessions[0]!.cancel).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(7500);expect((await result).name).toBe("TimeoutError");
    expect(Date.now()).toBe(28500);expect(p.sessions[1]!.cancel).toHaveBeenCalledOnce();
  });
  it("manual retry never starts another automatic attempt",async()=>{
    const p=provider(["","成功"]),q=startQuietSession(p.open,undefined,{autoRetry:false});q.pushPcm(raw);
    await expect(q.finish()).rejects.toMatchObject({kind:"empty"});expect(p.open).toHaveBeenCalledOnce();
  });
  it("Esc settles a stalled request and prevents a recovery call",async()=>{
    const p=provider(["stall","成功"]),q=startQuietSession(p.open);q.pushPcm(raw);
    const result=q.finish();await vi.advanceTimersByTimeAsync(1);q.cancel();
    expect(await result).toBe("");await vi.advanceTimersByTimeAsync(30000);expect(p.open).toHaveBeenCalledOnce();
  });
  it("all processing variants preserve sample lengths and never mutate the original",()=>{
    const copy=raw.slice();for(const mode of ["raw","gain","highpass","highpass-gain"] as const) {
      const result=enhanceQuietAudio([raw.subarray(0,7),raw.subarray(7)],mode);
      expect(result.frames.map(f=>f.length)).toEqual([7,15993]);expect(raw).toEqual(copy);
      if(mode==="raw")expect(result.frames[1]).toEqual(raw.subarray(7));
      if(mode==="highpass")expect(result.gainDb).toBe(0);
    }
  });
});
