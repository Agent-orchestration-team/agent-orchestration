import {z} from 'zod';
import type {ToolCall,ToolResult} from './registry.js';

export const artifactReply=z.discriminatedUnion('ok',[
  z.object({ok:z.literal(true),text:z.string().max(10000)}).strict(),
  z.object({ok:z.literal(false),code:z.enum(['PERMISSION_DENIED','NOT_FOUND','GATEWAY_ERROR'])}).strict(),
]);
export type ArtifactReply=z.infer<typeof artifactReply>;
export type ArtifactReader=(artifactId:string,signal?:AbortSignal)=>Promise<ArtifactReply>;

export async function readArtifact(call:ToolCall,read:ArtifactReader|undefined,signal?:AbortSignal):Promise<ToolResult> {
  const base={id:call.id,name:call.name};
  const args=z.object({artifactId:z.string().min(1).max(160)}).strict().safeParse(call.args);
  if (!args.success) return {...base,ok:false,code:'INVALID_TOOL_INPUT'};
  if (!read) return {...base,ok:false,code:'PERMISSION_DENIED'};
  signal?.throwIfAborted();
  try {
    const reply=artifactReply.parse(await read(args.data.artifactId,signal));
    signal?.throwIfAborted();
    return reply.ok ? {...base,ok:true,data:{artifactId:args.data.artifactId,text:reply.text}} : {...base,...reply};
  } catch {
    signal?.throwIfAborted();
    return {...base,ok:false,code:'GATEWAY_ERROR'};
  }
}
