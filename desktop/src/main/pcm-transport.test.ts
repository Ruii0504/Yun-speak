import { describe, expect, it, vi } from "vitest";
import { PcmPipeDecoder } from "./pcm-transport";
function packet(size:number,second:number,token:number,sequence:number,body=Buffer.alloc(0)) {
  const h=Buffer.alloc(16);h.writeUInt32LE(size,0);h.writeUInt32LE(second,4);h.writeUInt32LE(token,8);h.writeUInt32LE(sequence,12);return Buffer.concat([h,body]);
}
describe("ordered capture pipe",()=>{
  it("preserves metadata, all PCM samples and the drain marker under byte fragmentation",()=>{
    const order:string[]=[], control=vi.fn(()=>order.push("metadata")),pcm=vi.fn((_frame:Int16Array,_peak:number,_token:number,_sequence:number)=>order.push("pcm")),drain=vi.fn(()=>order.push("drain")),invalid=vi.fn();
    const parser=new PcmPipeDecoder({control,pcm,drain,invalid});
    const meta=Buffer.from(JSON.stringify({kind:"start",captureToken:7}));
    const data=Buffer.alloc(6);[100,-200,300].forEach((v,i)=>data.writeInt16LE(v,2*i));
    const stream=Buffer.concat([packet(0xffffffff,meta.length,0,0,meta),packet(6,0,7,1,data),packet(0,99,7,3)]);
    for(const byte of stream)parser.push(Buffer.from([byte]));parser.close();
    expect(order).toEqual(["metadata","pcm","drain"]);expect(pcm.mock.calls[0]![0]).toEqual(Int16Array.of(100,-200,300));
    expect(drain).toHaveBeenCalledWith(99,7,3);expect(invalid).not.toHaveBeenCalled();
  });
  it("reports truncated or malformed audio instead of silently dropping it",()=>{
    for(const input of [Buffer.alloc(3),packet(3,0,1,1),packet(0x200000,0,1,1)]) {
      const invalid=vi.fn(),pcm=vi.fn(),p=new PcmPipeDecoder({control:vi.fn(),pcm,drain:vi.fn(),invalid});
      p.push(input);p.close();expect(invalid).toHaveBeenCalledOnce();expect(pcm).not.toHaveBeenCalled();
    }
  });
});
