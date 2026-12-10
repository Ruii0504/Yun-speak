import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
function collector() {
  const source = readFileSync(new URL("./recorder.ts", import.meta.url), "utf8").match(/export const WORKLET = `([\s\S]*?)`;/)?.[1];
  if (!source) throw new Error("Worklet source missing");
  const messages: Array<{pcm?:Int16Array;peak?:number;flushed?:number}> = [];
  let Processor: any;
  runInNewContext(source, { AudioWorkletProcessor: class { port = { postMessage: (value: any) => messages.push(value), onmessage: null }; }, Int16Array, Math, registerProcessor: (_name:string, ctor:any) => { Processor=ctor; } });
  return { processor:new Processor(), messages };
}
describe("recording tail delivery", () => {
  it("flushes less than one 200ms frame before the drain marker", () => {
    const {processor,messages}=collector();
    processor.process([[new Float32Array([.5,-.5,.25])]]);
    expect(messages).toHaveLength(0);
    processor.port.onmessage({data:{flush:17}});
    expect(messages[0]?.pcm?.length).toBe(3);
    expect(messages[0]?.pcm?.[1]).toBe(-16384);
    expect(messages[1]).toEqual({flushed:17,samples:3});
  });
  it("does not lose peak values from earlier audio blocks", () => {
    const {processor,messages}=collector();
    processor.process([[new Float32Array(1600).fill(.7)]]);
    processor.process([[new Float32Array(1600).fill(.02)]]);
    expect(messages[0]?.peak).toBeCloseTo(.7);
    expect(messages[0]?.pcm?.length).toBe(3200);
  });
  it("does not add new audio after final flush", () => {
    const {processor,messages}=collector();
    processor.port.onmessage({data:{flush:23}});
    processor.process([[new Float32Array(4000).fill(.8)]]);
    expect(messages).toEqual([{flushed:23,samples:0}]);
  });
});
