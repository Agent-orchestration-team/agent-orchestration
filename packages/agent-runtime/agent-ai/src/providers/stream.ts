import {AgentError} from '../types.js';
import {array,object,text,ProviderError,streamIdleMs,type Transport} from './http.js';

type Wire = 'responses'|'gemini'|'chat'|'anthropic';
const maxBytes=8*1024*1024;
const invalid=()=>new AgentError('스트리밍 응답이 손상되었거나 완료 전에 중단되었습니다.');

async function* events(body:ReadableStream<Uint8Array>,signal?:AbortSignal|null) {
  const reader=body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
  const separator=/\r?\n\r?\n/g;
  let buffer='', size=0;
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal?.addEventListener('abort',cancel,{once:true});
  try {
    for (;;) {
      signal?.throwIfAborted();
      const {done,value}=await reader.read();
      signal?.throwIfAborted();
      size+=value?.length ?? 0;
      if (size>maxBytes) throw invalid();
      separator.lastIndex=Math.max(0,buffer.length-3);
      buffer+=done ? decoder.decode() : decoder.decode(value,{stream:true});
      let boundary;
      while ((boundary=separator.exec(buffer))) {
        const block=buffer.slice(0,boundary.index);
        buffer=buffer.slice(boundary.index+boundary[0].length);
        separator.lastIndex=0;
        const data=block.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).replace(/^ /,''));
        if (data.length) yield data.join('\n');
      }
      if (done) {
        if (buffer.trim() && !buffer.trim().startsWith(':')) throw invalid();
        break;
      }
    }
  } finally {
    signal?.removeEventListener('abort',cancel);
    await reader.cancel().catch(()=>{});reader.releaseLock();
  }
}

// Return the provider's normal final envelope to its existing validator and usage accounting.
export function streamingTransport(base:Transport,onDelta:(content:string)=>void):Transport {
  const transport:Transport=async(url,init)=>{
    const request=JSON.parse(String(init?.body));
    let target=String(url);
    // Anthropic Messages API (Claude direct) also sends `messages`; its URL tells it apart from chat completions.
    const format:Wire=request.contents ? 'gemini' : /\/v1\/messages(\?|$)/.test(target) ? 'anthropic' : request.messages ? 'chat' : 'responses';
    if (format==='gemini') target=target.replace(':generateContent',':streamGenerateContent?alt=sse');
    else if (format==='anthropic') request.stream=true;
    else {
      request.stream=true;
      if (format==='chat') request.stream_options={include_usage:true};
    }
    const response=await base(target,{...init,body:JSON.stringify(request)});
    if (!response.ok) return response;
    if (!response.body || !response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')) {
      await response.body?.cancel();throw invalid();
    }
    const signal=init?.signal;
    let answer='',reasoning='',finish='',done=false,usage:unknown,final:Record<string,unknown>|undefined;
    const calls=new Map<number,{id:string;type:string;function:{name:string;arguments:string}}>();
    const parts:Record<string,unknown>[]=[];
    // Anthropic: the message from message_start, content blocks by index, stop reason and usage from message_delta.
    let message:Record<string,unknown>|undefined;
    const blocks:Record<string,unknown>[]=[], json:string[]=[];
    const emit=(s:string)=>{signal?.throwIfAborted();if(s) onDelta(s);};
    // Once a stream is open, any failure is final. A retry could show the host the same text twice.
    // A stream that keeps sending (answer or reasoning) may run long; one that goes silent for AGENT_STREAM_IDLE_MS is stopped.
    const idleMs=streamIdleMs(), idle=new AbortController();
    let timer=setTimeout(()=>idle.abort(),idleMs);
    const readSignal=signal ? AbortSignal.any([signal,idle.signal]) : idle.signal;
    try {
    for await (const event of events(response.body,readSignal)) {
      clearTimeout(timer); timer=setTimeout(()=>idle.abort(),idleMs);
      if (event==='[DONE]') {done=true;break;}
      const chunk=object(JSON.parse(event));
      if (chunk.error) throw invalid();
      if (format==='anthropic') {
        const type=text(chunk.type);
        if (type==='message_start') message={...object(chunk.message)};
        else if (type==='content_block_start') {
          const index=chunk.index;
          if (!message || typeof index!=='number' || index!==blocks.length) throw invalid();
          blocks.push({...object(chunk.content_block)});json.push('');
        } else if (type==='content_block_delta') {
          const block=blocks[chunk.index as number], delta=object(chunk.delta);
          if (!block) throw invalid();
          if (delta.type==='text_delta') {block.text=text(block.text)+text(delta.text);emit(text(delta.text));}
          else if (delta.type==='input_json_delta') json[chunk.index as number]+=text(delta.partial_json);
          else if (delta.type==='thinking_delta') block.thinking=text(block.thinking)+text(delta.thinking);
          else if (delta.type==='signature_delta') block.signature=text(block.signature)+text(delta.signature);
          else if (delta.type==='citations_delta') block.citations=[...array(block.citations),delta.citation];
        } else if (type==='content_block_stop') {
          const i=chunk.index as number, block=blocks[i];
          if (!block) throw invalid();
          if (block.type==='tool_use' || block.type==='server_tool_use') block.input=json[i] ? JSON.parse(json[i]!) : {};
        } else if (type==='message_delta') {
          if (!message) throw invalid();
          Object.assign(message,object(chunk.delta));
          message.usage={...object(message.usage),...object(chunk.usage)};
        } else if (type==='message_stop') {done=true;break;}
        else if (type==='error') throw invalid();
      } else if (format==='responses') {
        if (chunk.type==='response.output_text.delta') emit(text(chunk.delta));
        if (chunk.type==='response.completed') {final=object(chunk.response);break;}
        if (['error','response.failed','response.incomplete'].includes(text(chunk.type))) throw invalid();
      } else if (format==='chat') {
        usage=chunk.usage ?? usage;
        const choice=object(array(chunk.choices)[0]), delta=object(choice.delta);
        if (delta.refusal) throw invalid();
        const content=text(delta.content); answer+=content;emit(content);
        reasoning+=text(delta.reasoning_content);
        for (const raw of array(delta.tool_calls)) {
          const entry=object(raw), fn=object(entry.function);
          if (typeof entry.index!=='number' || !Number.isSafeInteger(entry.index) || entry.index<0) throw invalid();
          const call=calls.get(entry.index) ?? {id:'',type:'function',function:{name:'',arguments:''}};
          if (entry.type && entry.type!=='function') throw invalid();
          call.id+=text(entry.id);call.function.name+=text(fn.name);call.function.arguments+=text(fn.arguments);
          calls.set(entry.index,call);
        }
        finish=text(choice.finish_reason)||finish;
      } else {
        usage=chunk.usageMetadata ?? usage;
        const candidate=object(array(chunk.candidates)[0]);
        for (const raw of array(object(candidate.content).parts)) {
          const part=object(raw), previous=parts.at(-1);
          if (typeof part.text==='string' && part.thought!==true) emit(part.text);
          if (previous && Object.keys(part).length===1 && typeof part.text==='string' &&
              typeof previous.text==='string' && Object.keys(previous).length===1) previous.text+=part.text;
          else parts.push(part);
        }
        finish=text(candidate.finishReason)||finish;
      }
    }
    } catch (error) {
      if (idle.signal.aborted && !signal?.aborted) throw new ProviderError('PROVIDER_TIMEOUT',`스트리밍 응답이 ${Math.round(idleMs/1000)}초 동안 오지 않아 중단했습니다.`,false);
      if (!(error instanceof AgentError) && !signal?.aborted) throw invalid();
      throw error;
    } finally { clearTimeout(timer); }
    signal?.throwIfAborted();
    if (format==='responses' && final) return Response.json(final);
    if (format==='anthropic' && done && message && message.stop_reason) return Response.json({...message,content:blocks});
    if (format==='gemini' && finish) {
      // One answer can span signed parts. Reassemble its text exactly as displayed.
      // For a tool turn, Gemini requires the signed parts on the next request.
      const resultParts=parts.some(part=>part.functionCall!==undefined)
        ? parts
        : [{text:parts.filter(part=>part.thought!==true).map(part=>text(part.text)).join('')}];
      return Response.json({usageMetadata:usage,candidates:[{finishReason:finish,content:{role:'model',parts:resultParts}}]});
    }
    if (format==='chat' && done && finish) return Response.json({usage,choices:[{finish_reason:finish,message:{
      role:'assistant',content:answer,...(reasoning && {reasoning_content:reasoning}),
      ...(calls.size && {tool_calls:[...calls.entries()].sort(([a],[b])=>a-b).map(([,v])=>v)}),
    }}]});
    throw invalid();
  };
  return Object.assign(transport,{streaming:true});
}
