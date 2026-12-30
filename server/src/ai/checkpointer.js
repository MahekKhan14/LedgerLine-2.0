// A LangGraph checkpoint saver backed by MySQL, so a conversation waiting for approval survives a restart and works
// when more than one copy of the server is running.
import { BaseCheckpointSaver, WRITES_IDX_MAP, copyCheckpoint, getCheckpointId } from '@langchain/langgraph-checkpoint';
import { all, get, run, tx } from '../db.js';

const nsOf = (config) => config.configurable?.checkpoint_ns ?? '';

export class MySqlSaver extends BaseCheckpointSaver {
  async tuple(row) {
    const writes = await all('SELECT task_id, channel, type, value FROM ai_checkpoint_write WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ? ORDER BY task_id, idx', [row.thread_id, row.checkpoint_ns, row.checkpoint_id]);
    const key = (id) => ({ configurable: { thread_id: row.thread_id, checkpoint_ns: row.checkpoint_ns, checkpoint_id: id } });
    return {
      config: key(row.checkpoint_id),
      checkpoint: await this.serde.loadsTyped(row.type, row.checkpoint),
      metadata: await this.serde.loadsTyped(row.type, row.metadata),
      parentConfig: row.parent_id ? key(row.parent_id) : undefined,
      pendingWrites: await Promise.all(writes.map(async (w) => [w.task_id, w.channel, await this.serde.loadsTyped(w.type, w.value)])),
    };
  }

  async getTuple(config) {
    const id = getCheckpointId(config);
    const row = await get(`SELECT * FROM ai_checkpoint WHERE thread_id = ? AND checkpoint_ns = ? ${id ? 'AND checkpoint_id = ?' : ''} ORDER BY checkpoint_id DESC LIMIT 1`,
      [config.configurable.thread_id, nsOf(config), ...(id ? [id] : [])]);
    return row ? this.tuple(row) : undefined;
  }

  async *list(config, { limit, before } = {}) {
    const b = before?.configurable?.checkpoint_id;
    const n = Math.min(100, Math.max(1, Number(limit) || 100));
    const rows = await all(`SELECT * FROM ai_checkpoint WHERE thread_id = ? AND checkpoint_ns = ? ${b ? 'AND checkpoint_id < ?' : ''} ORDER BY checkpoint_id DESC LIMIT ${n}`,
      [config.configurable.thread_id, nsOf(config), ...(b ? [b] : [])]);
    for (const row of rows) yield await this.tuple(row);
  }

  async put(config, checkpoint, metadata) {
    const thread = config.configurable.thread_id;
    const [type, data] = await this.serde.dumpsTyped(copyCheckpoint(checkpoint));
    const [, meta] = await this.serde.dumpsTyped(metadata);
    await run('REPLACE INTO ai_checkpoint (thread_id, checkpoint_ns, checkpoint_id, parent_id, type, checkpoint, metadata) VALUES (?,?,?,?,?,?,?)',
      [thread, nsOf(config), checkpoint.id, config.configurable.checkpoint_id ?? null, type, Buffer.from(data), Buffer.from(meta)]);
    return { configurable: { thread_id: thread, checkpoint_ns: nsOf(config), checkpoint_id: checkpoint.id } };
  }

  async putWrites(config, writes, taskId) {
    const { thread_id: thread, checkpoint_id: id } = config.configurable;
    for (let i = 0; i < writes.length; i += 1) {
      const [channel, value] = writes[i];
      const idx = WRITES_IDX_MAP[channel] ?? i;
      const [type, data] = await this.serde.dumpsTyped(value);
      // Ordinary writes are kept as first written; the special ones (negative idx: interrupt, resume, error) are replaced.
      await run(`${idx < 0 ? 'REPLACE' : 'INSERT IGNORE'} INTO ai_checkpoint_write (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, type, value) VALUES (?,?,?,?,?,?,?,?)`,
        [thread, nsOf(config), id, taskId, idx, channel, type, Buffer.from(data)]);
    }
  }

  async prune(threadId) {
    const last = await get("SELECT checkpoint_id FROM ai_checkpoint WHERE thread_id = ? AND checkpoint_ns = '' ORDER BY checkpoint_id DESC LIMIT 1", [threadId]);
    if (!last) return;
    await tx(async () => {
      await run('DELETE FROM ai_checkpoint_write WHERE thread_id = ? AND checkpoint_id <> ?', [threadId, last.checkpoint_id]);
      await run('DELETE FROM ai_checkpoint WHERE thread_id = ? AND checkpoint_id <> ?', [threadId, last.checkpoint_id]);
    });
  }

  async deleteThread(threadId) {
    await tx(async () => {
      await run('DELETE FROM ai_checkpoint_write WHERE thread_id = ?', [threadId]);
      await run('DELETE FROM ai_checkpoint WHERE thread_id = ?', [threadId]);
    });
  }
}
