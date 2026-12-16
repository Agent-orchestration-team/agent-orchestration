import type {StepInput} from './schema.js';
import {executeConnectedStep,hostTools,type WorkflowDependencies} from './work-step-executor.js';

// Supply a local response through the same adapter, validation and graph used by a live run.
export function demoConnectedStep(input:StepInput,host:WorkflowDependencies={}) {
  const spec=input.step.workStep!;
  return executeConnectedStep(input,{
     ...host,allowedTools:hostTools(host),
    env:{AI_BACKEND:'factchat',FACTCHAT_API_KEY:'fixture',OPENAI_MODEL:'fixture',GEMINI_MODEL:'fixture',CLAUDE_MODEL:'fixture'},
    transport:async (_url,init)=>{
      const body=JSON.parse(String(init?.body));
      const message=JSON.parse(body.messages.find((m:{role:string})=>m.role==='user').content);
      const artifact=message.inputs.find((i:{type:string})=>i.type==='file')?.value.artifactId;
      const canRead=body.tools?.some((t:{function:{name:string}})=>t.function.name==='read_artifact');
      const toolResult=body.messages.find((m:{role:string})=>m.role==='tool');
      if (canRead && artifact && !toolResult) {
        const call={id:'demo-read',type:'function',function:{name:'read_artifact',arguments:JSON.stringify({artifactId:artifact})}};
        if (body.stream) {
          const chunk={choices:[{delta:{tool_calls:[{index:0,...call}]},finish_reason:'tool_calls'}]};
          return new Response('data: '+JSON.stringify(chunk)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
        }
        return Response.json({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls:[call]}}]});
      }
      const received=toolResult && JSON.parse(toolResult.content);
      const value=received ? (received.ok ? received.data.text : received.code) : message.inputs[0]?.value;
      const text=typeof value==='string' ? value.split(/(?<=[.!?。])\s|\n/u)[0]! : JSON.stringify(value ?? '');
      const result=Object.fromEntries(spec.outputs.map(port=>{
        if (port.type==='url') return [port.name,'https://example.invalid/demo'];
        if (port.type==='text') return [port.name,'[DEMO '+input.step.id+'] '+text];
        return [port.name,Object.fromEntries(port.fields.map(f=>[f.name,f.type==='number' ? text.length : f.type==='boolean' ? true : text]))];
      }));
      if (body.stream) {
        const content=JSON.stringify(result);
        const parts=[content.slice(0,5),content.slice(5)];
        const frames=parts.map((s,i)=>'data: '+JSON.stringify({choices:[{delta:{content:s},finish_reason:i===1?'stop':null}]})+'\n\n');
        return new Response(frames.join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
      }
      return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]});
    },
  });
}
