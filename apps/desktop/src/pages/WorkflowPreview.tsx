import { useLayoutEffect, useRef, useState } from "react";
import { workflows } from "./workspaceDemo";

import type { Graph } from "../features/workspace/query";

export default function WorkflowPreview({ workflow = 0, saved }: { workflow?: number; saved?: Graph }) {
  const flow = saved ? {name:saved.name,steps:saved.nodes.map(n=>n.name)} : workflows[workflow];
  const [mode, setMode] = useState<"canvas" | "steps">("canvas");
  const [selected, select] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const canvas = useRef<HTMLDivElement>(null);
  const fitVersion = useRef(0);
  const inspectorTitle = useRef<HTMLHeadingElement>(null);
  const [bounds, setBounds] = useState<{x: number; y: number; width: number; height: number} | null>(null);
  const [fitMessage, setFitMessage] = useState("");
  useLayoutEffect(() => { if (selected !== null) inspectorTitle.current?.focus(); }, [selected]);
  function closeInspector() {
    const target = canvas.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    select(null);
    target?.focus();
  }
  async function fit() {
    const version = ++fitVersion.current;
    await document.fonts?.ready;
    const viewport = canvas.current;
    const graph = viewport?.querySelector<HTMLElement>(".graph");
    if (version !== fitVersion.current || !viewport || !graph) return;
    const origin = graph.getBoundingClientRect();
    const rects = Array.from(graph.querySelectorAll(".node,.edges path"), element => element.getBoundingClientRect());
    if (!rects.length || !viewport.clientWidth || !viewport.clientHeight || !rects.some(r => r.width || r.height)) {
      setFitMessage("그래프 크기를 확인할 수 없습니다. Steps에서 단계를 확인하세요."); return;
    }
    const left = Math.min(...rects.map(r => r.left)), top = Math.min(...rects.map(r => r.top));
    const width = (Math.max(...rects.map(r => r.right)) - left) / zoom + 4;
    const height = (Math.max(...rects.map(r => r.bottom)) - top) / zoom + 4;
    const scale = Math.min(1.8, (viewport.clientWidth - 40) / width, (viewport.clientHeight - 40) / height);
    setBounds({ x: (left - origin.left) / zoom - 2, y: (top - origin.top) / zoom - 2, width, height });
    setZoom(Math.max(.25, scale));
    viewport.scrollTop = 0;
    viewport.scrollLeft = 0;
    setFitMessage(scale < .25 ? "최소 배율에서도 일부가 화면을 벗어납니다. 스크롤하거나 Steps를 사용하세요." : "그래프 전체를 화면에 맞췄습니다.");
  }
  const positions = flow.steps.length === 7
    ? [[20, 155], [220, 155], [420, 65], [420, 265], [620, 155], [420, 395], [220, 395]]
    : flow.steps.map((_, i) => [25 + (i % 3) * 255, 60 + Math.floor(i / 3) * 205]);
  const edges = saved ? saved.edges.map(e => [saved.nodes.findIndex(n=>n.id===e.source_node),saved.nodes.findIndex(n=>n.id===e.target_node)]) : flow.steps.length === 7 ? [[0, 1], [1, 2], [1, 3], [2, 4], [3, 4], [4, 5], [5, 6]]
    : flow.steps.slice(1).map((_, i) => [i, i + 1]);
  const kindAt=(i:number)=>saved?.nodes[i].type ?? (i===0?"input":i===flow.steps.length-1?"output":"work_step");
  const nodeLabel=(i:number)=>kindAt(i)==="input"?"INPUT":kindAt(i)==="output"?"OUTPUT":`STEP ${i}`;
  const graphHeight=Math.max(540,...positions.map(([,y])=>y+150));
  return (
    <>
      <div className="pagehead"><div><h1>{flow.name}</h1><p>Workflow Preview · 단계와 연결 구조를 살펴보세요.</p></div>
        {!saved && <button disabled title="이 예시의 실행은 준비 중입니다.">실행 · 준비 중</button>}</div>
      {!saved && <p className="demo-notice">데모 데이터 · 노드 탐색과 화면 전환을 체험할 수 있습니다. 생성한 계획은 Home의 AI 계획·실행에서 확인하세요.</p>}
      <div className="toolbar">
        <div className="tabs" aria-label="미리보기 표시 방식">{(["canvas", "steps"] as const).map(value =>
          <button key={value} aria-pressed={mode === value} onClick={() => { fitVersion.current++; setMode(value); }}>{value === "canvas" ? "Canvas" : "Steps"}</button>)}</div>
        {mode === "canvas" && <div className="row"><button aria-label="축소" onClick={() => { setFitMessage(""); setZoom(Math.max(.25, zoom - .1)); }}>−</button>
          <small>{Math.round(zoom * 100)}%</small>
          <button aria-label="확대" onClick={() => { setFitMessage(""); setZoom(Math.min(1.8, zoom + .1)); }}>+</button>
          <button onClick={() => void fit()}>화면 맞춤</button></div>}
      </div>
      {mode === "canvas" && fitMessage && <small role="status">{fitMessage}</small>}
      <div className="canvas-wrap">
        <div className="canvas" ref={canvas}>
          {mode === "canvas" ? <div className="graph-area" style={{ width: (bounds?.width ?? 820) * zoom, height: (bounds?.height ?? graphHeight) * zoom, overflow: bounds ? "clip" : undefined }}>
            <div className="graph" style={{ height:graphHeight, transform: `scale(${zoom}) translate(${- (bounds?.x ?? 0)}px, ${- (bounds?.y ?? 0)}px)` }}>
              <svg className="edges" style={{height:graphHeight}} viewBox={`0 0 820 ${graphHeight}`} aria-hidden="true">{edges.map(([a, b], i) => {
                const [x, y] = positions[a], [nextX, nextY] = positions[b];
                return <path key={`${a}-${b}-${i}`} d={`M${x + 85},${y + 53} C${x + 185},${y + 53} ${nextX - 15},${nextY + 53} ${nextX + 85},${nextY + 53}`} />;
              })}</svg>
              {flow.steps.map((name, index) => <button key={index} className={`node ${kindAt(index)}`}
                aria-label={`${nodeLabel(index)} ${name}`}
                aria-pressed={selected === index} style={{ left: positions[index][0], top: positions[index][1] }} onClick={() => select(index)}>
                <span>{nodeLabel(index)}</span>
                <strong>{name}</strong><small>{saved ? saved.nodes[index].type : "예시 단계"}</small>
              </button>)}
            </div>
          </div> : <div className="steps-list">{flow.steps.map((name, index) =>
            <button key={index} aria-label={`${index + 1} ${name}`} aria-pressed={selected === index} onClick={() => select(index)}><span className="step-number">{index + 1}</span>{name}</button>)}</div>}
        </div>
        {selected !== null && <aside className="inspector" aria-label="노드 상세">
          <div className="row between"><span className="eyebrow">STEP DETAILS</span><button aria-label="노드 상세 닫기" onClick={closeInspector}>×</button></div><h2 ref={inspectorTitle} tabIndex={-1}>{flow.steps[selected]}</h2>
          {saved ? <><p>{saved.nodes[selected].id} · {saved.nodes[selected].type}</p>{saved.edges.filter(e=>e.source_node===saved.nodes[selected].id||e.target_node===saved.nodes[selected].id).map((e,i)=><p key={i}>{e.source_node}.{e.source_port} → {e.target_node}.{e.target_port}</p>)}</> : <><p>선택한 예시 단계의 입력과 출력을 확인합니다.</p>
          <h3>입력</h3><p>{selected === 0 ? "업무 목적과 참고 자료" : "이전 단계의 구조화된 결과"}</p>
          <h3>실행 모델</h3><span className="badge">미연결 · 데모</span>
          <h3>출력</h3><p>{selected === flow.steps.length - 1 ? "예시 결과물 모음" : "구조화된 데이터와 요약"}</p></>}
        </aside>}
      </div>
      <section className="editbox"><label htmlFor="workflow-edit">흐름을 어떻게 바꿀까요?</label>
        <div className="row"><input id="workflow-edit" disabled placeholder="자연어 Workflow 수정은 준비 중입니다." /><button disabled>변경 미리보기</button></div></section>
    </>
  );
}
