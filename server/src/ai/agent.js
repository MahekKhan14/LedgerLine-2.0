// A stateful, multi-step agent built with LangGraph:
//
//   guard -> agent -> (read tools) -> (wait for approval, then change tools) -> agent -> ... -> check the reply
//
// The state is saved in MySQL after every step. A proposed change pauses the graph (interrupt) until the person
// approves or rejects it.
import { Annotation, MessagesAnnotation, StateGraph, START, END, interrupt, Command } from '@langchain/langgraph';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { chatModel } from './models.js';
import { AGENT_SYSTEM } from './prompts.js';
import { MySqlSaver } from './checkpointer.js';
import { toolsFor, isWrite, runRead, runWrite, describeWrite } from './tools.js';
import { checkInput, checkOutput, redact } from './guardrails.js';
import { todayStr } from '../db.js';
import { MAX_AGENT_STEPS, HISTORY_MESSAGES, MODEL_TIMEOUT_MS } from './config.js';

const State = Annotation.Root({
  ...MessagesAnnotation.spec,
  steps: Annotation({ reducer: (_, v) => v, default: () => 0 }),
  blocked: Annotation({ reducer: (_, v) => v, default: () => false }),
  sources: Annotation({ reducer: (_, v) => v, default: () => [] }),
});

const textOf = (m) => (typeof m?.content === 'string' ? m.content : (m?.content || []).filter((p) => p.type === 'text').map((p) => p.text).join(''));
const lastCalls = (messages) => { for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i] instanceof AIMessage) return messages[i].tool_calls || []; return []; };
const answered = (messages, id) => messages.some((m) => m instanceof ToolMessage && m.tool_call_id === id);
const openWrites = (messages) => lastCalls(messages).filter((c) => isWrite(c.name) && !answered(messages, c.id));
const reply = (call, content) => new ToolMessage({ tool_call_id: call.id, name: call.name, content: typeof content === 'string' ? content : JSON.stringify(content) });

/** The latest messages, cut only at the start of a question so tool calls and their results stay together. */
export function recent(messages, max = HISTORY_MESSAGES) {
  if (messages.length <= max) return messages;
  let start = messages.length - max;
  while (start < messages.length && !(messages[start] instanceof HumanMessage)) start += 1;
  if (start < messages.length) return messages.slice(start);
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i] instanceof HumanMessage) return messages.slice(i);
  return messages;
}

/** A run that was cut off can leave a tool call without a result, which the model API rejects for ever after. Fill the gap. */
export function repair(messages) {
  const out = [];
  for (let i = 0; i < messages.length; i += 1) {
    out.push(messages[i]);
    const calls = messages[i] instanceof AIMessage ? messages[i].tool_calls || [] : [];
    if (!calls.length) continue;
    const results = [];
    while (messages[i + 1] instanceof ToolMessage) { results.push(messages[i + 1]); i += 1; }
    out.push(...results, ...calls.filter((c) => !results.some((r) => r.tool_call_id === c.id)).map((c) => reply(c, { error: 'This step was interrupted.' })));
  }
  return out;
}

const guard = async (state) => {
  const last = state.messages.at(-1);
  const check = checkInput(textOf(last));
  if (check.ok) return { steps: 0, blocked: false, sources: [] };
  // The blocked text is replaced, so it cannot influence later turns.
  return { blocked: true, sources: [], messages: [new HumanMessage({ id: last.id, content: '[a message was blocked by the safety rules]' }), new AIMessage(check.reason)] };
};

const agent = async (state, config) => {
  const ctx = config.configurable.ctx;
  const system = new SystemMessage(AGENT_SYSTEM.replace('{today}', todayStr()).replace('{name}', ctx.user.name).replace('{role}', ctx.user.role === 'admin' ? 'finance lead' : ctx.user.role));
  const last = state.steps >= MAX_AGENT_STEPS - 1;
  const model = last ? chatModel() : chatModel().bindTools(toolsFor(ctx));
  let res = await model.invoke([system, ...recent(repair(state.messages))], { signal: AbortSignal.timeout(MODEL_TIMEOUT_MS) });
  if (last && res.tool_calls?.length) res = new AIMessage('That needs more steps than I can take at once. Please ask for one part at a time.');
  return { messages: [res], steps: state.steps + 1 };
};

const reads = async (state, config) => {
  const ctx = config.configurable.ctx;
  ctx.sources = [...state.sources];
  const messages = [];
  for (const call of lastCalls(state.messages).filter((c) => !isWrite(c.name))) messages.push(reply(call, redact(await runRead(call, ctx))));
  return { messages, sources: ctx.sources };
};

// Nothing may be written before interrupt(): when the person answers, this node runs again from the top.
const approve = async (state, config) => {
  const ctx = config.configurable.ctx;
  const checked = [];
  for (const call of openWrites(state.messages).slice(0, 8)) checked.push({ call, ...(await describeWrite(call, ctx)) });
  const actions = checked.filter((c) => c.summary).map((c) => ({ id: c.call.id, name: c.call.name, summary: c.summary }));
  const decision = actions.length ? interrupt({ actions }) : null;
  const messages = [];
  for (const c of checked) {
    if (c.error) messages.push(reply(c.call, { error: c.error }));
    else if (decision?.approve === true && decision.ids.includes(c.call.id)) {
      // This node must not fail after a change is saved, or the same approval would be offered again.
      let result;
      try { result = await runWrite(c.call, ctx); } catch (e) { console.error('Assistant change failed', c.call.name, e.message); result = { error: 'It could not be saved. Check the record before trying again.' }; }
      ctx.done.push(result.ok ? result.done : `Not done: ${result.error}`);
      messages.push(reply(c.call, result));
    } else messages.push(reply(c.call, { rejected: true, note: 'The person did not approve this change. Nothing was changed.' }));
  }
  for (const call of openWrites(state.messages).slice(8)) messages.push(reply(call, { error: 'Too many changes at once.' }));
  return { messages };
};

const review = async (state) => {
  const last = state.messages.at(-1);
  let turnStart = state.messages.length - 1;
  while (turnStart > 0 && !(state.messages[turnStart] instanceof HumanMessage)) turnStart -= 1;
  // Amounts may come from this turn's tools, from earlier turns, or from what the person typed.
  const evidence = state.messages.filter((m) => m instanceof ToolMessage || m instanceof HumanMessage).map(textOf).join('\n');
  const usedDocs = state.messages.slice(turnStart).some((m) => m instanceof ToolMessage && m.name === 'search_knowledge');
  const out = checkOutput(textOf(last), { evidence, sourceCount: state.sources.length, needsCitation: usedDocs });
  // Kept alongside the model's own data (which includes what it needs to continue the conversation).
  return { messages: [new AIMessage({ id: last.id, content: out.text, additional_kwargs: { ...last.additional_kwargs, checked: true, warnings: out.warnings, sources: state.sources }, tool_calls: [] })] };
};

export const saver = new MySqlSaver();
export const graph = new StateGraph(State)
  .addNode('guard', guard)
  .addNode('agent', agent)
  .addNode('reads', reads)
  .addNode('approve', approve)
  .addNode('review', review)
  .addEdge(START, 'guard')
  .addConditionalEdges('guard', (s) => (s.blocked ? END : 'agent'), ['agent', END])
  .addConditionalEdges('agent', (s) => (s.messages.at(-1).tool_calls?.length ? 'reads' : 'review'), ['reads', 'review'])
  .addConditionalEdges('reads', (s) => (openWrites(s.messages).length ? 'approve' : 'agent'), ['approve', 'agent'])
  .addEdge('approve', 'agent')
  .addEdge('review', END)
  .compile({ checkpointer: saver });

const configFor = (threadId, ctx) => ({ configurable: { thread_id: threadId, ctx }, recursionLimit: 30 });

/** What the screen shows: the conversation, and any change waiting for approval. */
export async function view(threadId) {
  const snap = await graph.getState({ configurable: { thread_id: threadId } });
  const messages = [];
  for (const m of snap.values?.messages || []) {
    if (m instanceof HumanMessage) messages.push({ role: 'you', text: textOf(m) });
    else if (m instanceof AIMessage && !m.tool_calls?.length && textOf(m)) messages.push({ role: 'assistant', text: redact(textOf(m)), sources: m.additional_kwargs?.sources || [], warnings: m.additional_kwargs?.warnings || [] });
  }
  const pending = (snap.tasks || []).flatMap((t) => t.interrupts || []).flatMap((i) => i.value?.actions || []);
  return { messages, pending };
}

export const send = (threadId, message, ctx) => graph.invoke({ messages: [new HumanMessage(message)] }, configFor(threadId, ctx));
export const decide = (threadId, decision, ctx) => graph.invoke(new Command({ resume: decision }), configFor(threadId, ctx));
