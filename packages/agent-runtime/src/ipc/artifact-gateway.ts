import {randomUUID} from 'node:crypto';
import {artifactReply,toolIdempotencyKey,webSearchReply,type ArtifactReply,type WebSearchReply} from 'agent-ai-execution';
import type {ArtifactContext} from '../workflow/work-step-executor.js';
import type {Message} from './protocol.js';

type Pending = {runId:string;stepId:string;tool:'read_artifact'|'web_search';finish:(reply:unknown)=>void};
// One pending reply per call, correlated to the run, the step and the tool that requested it.
// The name is kept for compatibility. The gateway serves every host-run tool.
export class ArtifactGateway {
  private pending=new Map<string,Pending>();
  constructor(private send:(message:Message)=>void) {}

  private request<R>(tool:Pending['tool'],context:{runId:string;stepId:string},signal:AbortSignal,fail:R,event:(callId:string)=>Message):Promise<R> {
    signal.throwIfAborted();
    const callId=randomUUID();
    return new Promise(resolve=>{
      const finish=(reply:unknown)=>{
        this.pending.delete(callId);
        clearTimeout(timer);
        signal.removeEventListener('abort',cancel);
        resolve(reply as R);
      };
      const cancel=()=>finish(fail);
      const timer=setTimeout(cancel,30000);
      this.pending.set(callId,{runId:context.runId,stepId:context.stepId,tool,finish});
      signal.addEventListener('abort',cancel,{once:true});
      try {this.send(event(callId));} catch {cancel();}
    });
  }

  read(requestId:string,context:ArtifactContext,signal:AbortSignal):Promise<ArtifactReply> {
    return this.request('read_artifact',context,signal,{ok:false,code:'GATEWAY_ERROR'} as ArtifactReply,
      callId=>({protocolVersion:1,type:'event',event:'tool.request',requestId,callId,tool:'read_artifact',...context,
        idempotencyKey:toolIdempotencyKey(context,'read_artifact',{artifactId:context.artifactId})}));
  }

  search(requestId:string,context:{runId:string;stepId:string},query:string,signal:AbortSignal):Promise<WebSearchReply> {
    return this.request('web_search',context,signal,{ok:false,code:'GATEWAY_ERROR'} as WebSearchReply,
      callId=>({protocolVersion:1,type:'event',event:'tool.request',requestId,callId,tool:'web_search',query,...context,
        idempotencyKey:toolIdempotencyKey(context,'web_search',{query})}));
  }

  respond(callId:string,runId:string,stepId:string,reply:unknown) {
    const call=this.pending.get(callId);
    if (!call || call.runId!==runId || call.stepId!==stepId) return false;
    const parsed=(call.tool==='read_artifact' ? artifactReply : webSearchReply).safeParse(reply);
    if (!parsed.success) return false;
    call.finish(parsed.data);return true;
  }
}
