import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from "react";
import {Button, Dialog, DialogActions, DialogClose, Icon, IconButton, SearchField, Select, Textarea, TextField} from "@lodestory/ui";
import type {AgentProject, AgentReference, AgentSession, AgentTurn} from "@lodestory/sdk/agent-context";
import type {AgentCoreService, AgentTurnEvent} from "@lodestory/sdk/agent-core";
import type {AgentModelSelection, AgentModelSettingsService} from "@lodestory/sdk/agent-models";
import type {ConfigService} from "@lodestory/sdk/config";
import type {SettingsService} from "@lodestory/sdk/settings";
import {FloatingWindow} from "./FloatingWindow";
import {AgentMarkdown} from "./AgentMarkdown";

type Draft = {text: string; references: readonly AgentReference[]; connection?: string; selection?: AgentModelSelection};
export type PanelState = {
  core: AgentCoreService; project: AgentProject; config: ConfigService; models: AgentModelSettingsService; settings: SettingsService;
  drafts: Map<string, Draft>; pending: Map<string, AgentTurnEvent>; unread: Set<string>;
  view: "chat" | "list" | "memory"; visible: boolean; show(open: boolean): void; refresh(): void; revision(): number; subscribe(fn: () => void): () => void;
};
type Action = {type: "rename" | "delete"; session: AgentSession} | {type: "memory"; index?: number};
function status(turn: AgentTurn, compacting = false) {
  if (turn.status !== "running") {
    const text = {cancelled: "已停止", interrupted: "已中断", failed: turn.error ?? "生成失败", completed: ""}[turn.status];
    return {text};
  }
  if (compacting) return {text: "正在压缩上下文…", loading: "compacting"};
  const last = turn.messages[turn.messages.length - 1];
  if (last?.type === "tool" && !last.result) {
    return last.change ? {text: "等待确认", waiting: true} : {text: "工具执行中", loading: "tool"};
  }
  return last?.type === "text" ? {text: "生成中", loading: "generating"} : {text: "思考中", loading: "thinking"};
}

function Transcript({turn, core, remember, retry, report, compacting}: {
  compacting: boolean;
  turn: AgentTurn; core: AgentCoreService; remember(text: string): void; retry?: () => void; report(text: string): void;
}) {
  const progress = status(turn, compacting);
  const retryInline = turn.messages[turn.messages.length - 1]?.type === "text" && turn.status === "completed";
  const retryButton = retry && <IconButton label="重新生成" onClick={retry}><Icon name="refresh"/></IconButton>;
  return <article className="agent-turn">
    <section className="agent-question">
      {turn.references.map((ref, i) => <details key={i}><summary>{ref.title}</summary><pre>{ref.text}</pre></details>)}
      <p>{turn.input}</p>
    </section>
    <small>{turn.provider} · {turn.modelId}</small>
    {turn.messages.map((message, i) => message.type === "text"
      ? <div key={i} className="agent-answer">
        <AgentMarkdown text={message.text}/>
        {turn.status !== "running" && <div className="agent-row">
          <IconButton label="复制" onClick={() => void navigator.clipboard.writeText(message.text)
            .then(() => report("已复制"), () => report("复制失败。"))}><Icon name="copy"/></IconButton>
          <IconButton label="保存为作品记忆" onClick={() => remember(message.text)}><Icon name="bookmarkPlus"/></IconButton>
          {retryInline && i === turn.messages.length - 1 && retryButton}
        </div>}
      </div>
      : <section key={i} className="agent-call">
        <details><summary>{message.name} · {message.result ? message.result.ok ? "已完成" : "未执行或失败"
          : turn.status !== "running" ? "已中断" : message.change ? "等待确认" : "执行中"}</summary>
          <pre>{JSON.stringify(message.args, null, 2)}</pre>
          {message.result && <pre>{message.result.ok ? JSON.stringify(message.result.value, null, 2) : message.result.error}</pre>}
        </details>
        {message.change && !message.result && turn.status === "running" && <>
          <strong>{message.change.target}</strong><pre>{message.change.content}</pre>
          <div className="agent-row">
            <Button onClick={() => core.answerApproval(turn.id, message.callId, false)}>拒绝</Button>
            <Button variant="primary" onClick={() => core.answerApproval(turn.id, message.callId, true)}>允许本次</Button>
          </div>
        </>}
      </section>)}
    {!retryInline && <div className="agent-row">
      <small role="status">
        {progress.loading
          ? <span key={progress.loading} className="agent-loading" data-phase={progress.loading}>{progress.text}</span>
          : progress.text}
      </small>
      {retryButton}
    </div>}
  </article>;
}

function ContextUsage({used, limit}: NonNullable<AgentTurn["usage"]>) {
  if (!Number.isFinite(used) || used < 0 || !Number.isFinite(limit) || limit <= 0) return null;
  const percent = Math.min(used / limit, 1) * 100;
  const details = `${Math.round(percent)}% · ${used.toLocaleString()} / ${limit.toLocaleString()} tokens`;
  return <small className="agent-context-usage" role="meter" aria-label="上下文占用（估算）"
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} aria-valuetext={details}
    title={`上下文占用（估算） ${details}`}>
    <svg viewBox="0 0 26 26" fill="none" strokeWidth="2" aria-hidden="true" focusable="false">
      <circle cx="13" cy="13" r="12" stroke="currentColor" opacity=".25"/>
      {percent > 0 && <circle cx="13" cy="13" r="12" stroke="currentColor" strokeLinecap="round"
        transform="rotate(-90 13 13)" pathLength="100" strokeDasharray={`${percent} 100`}/>}
    </svg>
    {Math.round(percent)}%
  </small>;
}

export function AgentPanel({panel, layer, active}: {panel: PanelState; layer?: HTMLElement; active: boolean}) {
  const {project, models, core} = panel;
  useSyncExternalStore(panel.subscribe, panel.revision);
  const state = useSyncExternalStore(project.subscribe, project.getSnapshot);
  const settings = useSyncExternalStore(models.subscribe, models.getSnapshot);
  const view = panel.view;
  function setView(value: PanelState["view"]) { panel.view = value; panel.refresh(); }
  const [search, setSearch] = useState("");
  const [action, setAction] = useState<Action>();
  const [edit, setEdit] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const session = state.sessions.find(s => s.id === state.selected);
  const key = session?.id ?? "";
  const draft = panel.drafts.get(key) ?? {text: "", references: []};
  const choices = settings.connections.filter(c => c.models.length);
  const selected = session ? session.model : draft.selection ?? settings.defaultModel;
  const connection = choices.find(c => c.id === (draft.connection ?? selected?.connectionId));
  const model = connection?.id === selected?.connectionId ? connection?.models.find(m => m.id === selected?.modelConfigId) : null;
  const pending = panel.pending.get(key);
  const running = pending?.turn;
  const last = state.turns[state.turns.length - 1];
  const changedProvider = connection && (last ? last.model.connectionId !== connection.id : state.memory.length > 0 && settings.defaultModel?.connectionId !== connection.id);
  const waiting = [...panel.pending.values()].some(e => status(e.turn).waiting);
  const badge = waiting ? "待确认" : panel.unread.size ? "新回复" : panel.pending.size ? "运行中" : "";

  function update(changes: Partial<Draft>) {
    panel.drafts.set(key, {...draft, ...changes});
    panel.refresh();
  }
  async function run(fn: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try { await fn(); }
    catch (error) { setNotice(error instanceof Error ? error.message : "操作失败，请重试。"); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (panel.visible && view === "chat" && panel.unread.delete(key)) panel.refresh();
  }, [panel, panel.visible, view, key]);
  useLayoutEffect(() => { stick.current = true; }, [key, view, panel.visible]);
  useLayoutEffect(() => {
    if (scroll.current && stick.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [state.turns, key, panel.visible, view, active]);
  function send(previous?: AgentTurn) {
    if (!model || !connection || running || busy) return;
    const input = previous?.input ?? draft.text.trim();
    if (!input) return;
    const selection = {connectionId: connection.id, modelConfigId: model.id};
    void run(async () => {
      const sessionId = session?.id ?? await project.create(selection);
      stick.current = true;
      await core.startTurn({input, references: previous?.references ?? draft.references, model: selection, sessionId});
      if (!previous) {
        const current = panel.drafts.get(key);
        if (current === draft) panel.drafts.delete(key);
        else if (current) panel.drafts.set(key, {...current, text: "", references: current.references.filter(r => !draft.references.includes(r))});
      }
      panel.refresh();
    });
  }
  function remember(text: string, index?: number) {
    setEdit(text);
    setAction({type: "memory", index});
  }
  function confirm() {
    if (!action) return;
    void run(async () => {
      if (action.type === "memory") {
        const memory = [...state.memory];
        memory.splice(action.index ?? memory.length, action.index === undefined ? 0 : 1, ...edit.trim() ? [edit.trim()] : []);
        await project.setMemory(memory);
      } else if (action.type === "delete") {
        setAction(undefined);
        await project.remove(action.session.id);
        panel.drafts.delete(action.session.id);
        panel.unread.delete(action.session.id);
        if (!project.getSnapshot().sessions.length) setView("chat");
      } else await project.update(action.session.id, {title: edit.trim()});
      setAction(undefined);
    });
  }

  return <>
    <Button variant="ghost" aria-expanded={panel.visible} disabled={!active} onClick={() => panel.show(!panel.visible)}>
      Agent{badge && <small> · {badge}</small>}
    </Button>
    {active && layer && panel.visible && <FloatingWindow config={panel.config} layer={layer}
      onError={() => setNotice("窗口位置保存失败。")}
      header={<>
        <IconButton label={view === "chat" ? "会话列表" : "返回对话"} onClick={() => setView(view === "chat" ? "list" : "chat")}>
          <Icon name={view === "chat" ? "history" : "arrowLeft"}/>
        </IconButton>
        <strong>{view === "list" ? "会话列表" : view === "memory" ? "作品记忆" : session?.title ?? "新会话"}</strong>
        <IconButton label="作品记忆" onClick={() => setView(view === "memory" ? "chat" : "memory")}><Icon name="book"/></IconButton>
        <IconButton label="新建会话" disabled={busy} onClick={() => void run(async () => {
          await project.create(settings.defaultModel); setView("chat");
        })}><Icon name="plus"/></IconButton>
        <IconButton label="最小化" onClick={() => panel.show(false)}><Icon name="minus"/></IconButton>
      </>}>
      {(notice || state.error) && <div className="agent-row agent-notice" role="status">{state.error ?? notice}
        {state.error && <Button variant="ghost" onClick={() => void run(project.flush)}>重试</Button>}
        {!state.error && <IconButton label="关闭提示" onClick={() => setNotice("")}><Icon name="close"/></IconButton>}
      </div>}
      {view === "list" ? <div className="agent-scroll">
        <SearchField label="搜索会话" value={search} onChange={e => setSearch(e.target.value)}/>
        {state.sessions.filter(s => s.title.toLowerCase().includes(search.toLowerCase())).map(s =>
          <div className="agent-row agent-session" key={s.id} data-current={s.id === key}>
            <Button disabled={busy} variant="ghost" onClick={() => void run(async () => { await project.select(s.id); setView("chat"); })}>
              <span>{s.title}</span>
            </Button>
            <small>{panel.pending.has(s.id) ? status(panel.pending.get(s.id)!.turn, panel.pending.get(s.id)?.type === "compacting").text : panel.unread.has(s.id) ? "新回复" : ""}</small>
            <IconButton label="重命名" onClick={() => { setAction({type: "rename", session: s}); setEdit(s.title); }}><Icon name="pencil"/></IconButton>
            <IconButton label="删除会话" onClick={() => setAction({type: "delete", session: s})}><Icon name="trash"/></IconButton>
          </div>)}
      </div> : view === "memory" ? <div className="agent-scroll">
        <p>仅在当前作品的所有会话间共享，从下一回合生效。</p>
        {state.memory.map((item, i) => <div className="agent-row" key={i}><pre>{item}</pre>
          <IconButton label="编辑记忆" onClick={() => remember(item, i)}><Icon name="pencil"/></IconButton>
          <IconButton label="删除记忆" onClick={() => remember("", i)}><Icon name="trash"/></IconButton>
        </div>)}
        <Button variant="ghost" onClick={() => remember("")}><Icon name="plus"/>添加作品记忆</Button>
      </div> : <>
        <div className="agent-scroll" ref={scroll} onScroll={e => {
          const node = e.currentTarget;
          stick.current = node.scrollHeight - node.clientHeight - node.scrollTop < 56;
        }}>
          {state.turns[0]?.sequence > 1 && <Button variant="ghost" onClick={() => void run(project.loadEarlier)}>加载更早记录</Button>}
          {!state.turns.length && <div className="agent-start"><Icon name="book" size="large"/>
            <strong>想聊聊这部作品的哪一部分？</strong>
            <p>选中正文或右键点击人物、章节，选择「添加到 AI 会话」即可引用。</p>
          </div>}
          {state.turns.map(turn => <Transcript key={turn.id} turn={turn} core={core} report={setNotice}
            compacting={pending?.turnId === turn.id && pending.type === "compacting"}
            remember={text => remember(text)} retry={!running && model && !busy ? () => send(turn) : undefined}/>)}
        </div>
        <footer>
          {!choices.length ? <Button variant="ghost" onClick={() => panel.settings.open("agent.models")}>前往设置 ➔ Agent ➔ 模型</Button>
            : !model && <small>{selected && !draft.connection ? "原型号不可用，请重新选择。" : "请选择厂商和型号。"}</small>}
          {changedProvider && <small>继续对话将把作品记忆、所需历史和引用发送给 {connection.name}。</small>}
          {!!draft.references.length && <div className="agent-references">{draft.references.map((ref, i) =>
            <div className="agent-row" key={i}><details><summary>{ref.title}</summary><pre>{ref.text}</pre></details>
              <IconButton label={"移除引用 " + ref.title} onClick={() => update({references: draft.references.filter((_, n) => n !== i)})}>
                <Icon name="close" size="small"/>
              </IconButton>
            </div>)}</div>}
          <Textarea aria-label="发送给 Agent" rows={3} placeholder="输入问题，Shift + Enter 换行" value={draft.text}
            disabled={busy} onChange={e => update({text: e.target.value})} onKeyDown={e => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault(); send();
              }
            }}/>
          <div className="agent-row agent-controls">
            <Select disabled={busy} variant="toolbar" aria-label="厂商" placeholder="厂商" value={connection?.id ?? null}
              options={choices.map(c => ({value: c.id, label: c.name}))}
              onValueChange={connection => update({connection, selection: undefined})}/>
            <Select disabled={busy} variant="toolbar" aria-label="型号" placeholder="型号" value={model?.id ?? null}
              options={connection?.models.map(m => ({value: m.id, label: m.modelId})) ?? []}
              onValueChange={id => {
                if (!connection) return;
                const selection = {connectionId: connection.id, modelConfigId: id};
                update({connection: undefined, selection});
                if (session) void run(() => project.update(key, {model: selection}));
              }}/>
            {last?.usage && <ContextUsage {...last.usage}/>}
            {running ? <IconButton label="停止生成" onClick={() => void core.cancelTurn(running.id)}>
              <Icon name="stop" size="medium"/>
            </IconButton> : <IconButton label="发送" tooltip="发送 (Enter)" disabled={busy || !model || !draft.text.trim()} onClick={() => send()}>
              <Icon name="arrowUp" size="medium"/>
            </IconButton>}
          </div>
        </footer>
      </>}
      {action && <Dialog open title={action.type === "delete" ? "删除「" + action.session.title + "」？"
        : action.type === "rename" ? "重命名会话" : "保存为作品记忆"} size="narrow"
        busy={busy} onOpenChange={open => { if (!open) setAction(undefined); }}>
        {action.type === "delete" ? <p>将删除整段会话，已完成的作品修改和作品记忆会保留。</p>
          : action.type === "rename" ? <TextField aria-label="会话标题" value={edit} onChange={e => setEdit(e.target.value)}/>
          : <Textarea rows={6} aria-label="作品记忆" value={edit} onChange={e => setEdit(e.target.value)}/>}
        <DialogActions><DialogClose>取消</DialogClose>
          <Button variant={action.type === "delete" || action.type === "memory" && !edit.trim() ? "danger" : "primary"}
            disabled={busy || !edit.trim() && (action.type === "rename" || action.type === "memory" && action.index === undefined)}
            onClick={confirm}>{action.type === "delete" ? panel.pending.has(action.session.id) ? "停止并删除" : "确认删除"
              : action.type === "memory" && !edit.trim() ? "删除记忆" : "保存"}</Button>
        </DialogActions>
      </Dialog>}
    </FloatingWindow>}
  </>;
}
