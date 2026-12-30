import { T } from './001_core.js';

// Knowledge library, vectors, assistant conversations and the LangGraph checkpoints that let a conversation pause
// for approval and continue later, even after a restart. New tables only: nothing existing is altered.
export default {
  id: '004_ai',
  async up({ exec }) {
    await exec([
      T('kb_document', `
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(190) NOT NULL,
  filename VARCHAR(190) NULL,
  visibility VARCHAR(8) NOT NULL DEFAULT 'lead',
  content_sha CHAR(64) NOT NULL,
  chars INT NOT NULL DEFAULT 0,
  created_by INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_kb_sha (content_sha),
  CONSTRAINT ck_kb_visibility CHECK (visibility IN ('all','lead')),
  CONSTRAINT fk_kb_user FOREIGN KEY (created_by) REFERENCES users(id)`),
      T('kb_chunk', `
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  document_id INT NOT NULL,
  seq INT NOT NULL,
  content TEXT NOT NULL,
  embedding BLOB NULL,
  embedding_model VARCHAR(60) NULL,
  KEY idx_kb_chunk_doc (document_id, seq),
  CONSTRAINT fk_kb_chunk_doc FOREIGN KEY (document_id) REFERENCES kb_document(id) ON DELETE CASCADE`),
      T('ai_thread', `
  id CHAR(36) NOT NULL PRIMARY KEY,
  user_id INT NOT NULL,
  role VARCHAR(20) NOT NULL,
  title VARCHAR(120) NOT NULL,
  status VARCHAR(8) NOT NULL DEFAULT 'idle',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ai_thread_user (user_id, updated_at),
  CONSTRAINT ck_ai_thread_status CHECK (status IN ('idle','running','waiting')),
  CONSTRAINT fk_ai_thread_user FOREIGN KEY (user_id) REFERENCES users(id)`),
      T('ai_checkpoint', `
  thread_id CHAR(36) NOT NULL,
  checkpoint_ns VARCHAR(100) NOT NULL DEFAULT '',
  checkpoint_id VARCHAR(64) NOT NULL,
  parent_id VARCHAR(64) NULL,
  type VARCHAR(20) NOT NULL,
  checkpoint LONGBLOB NOT NULL,
  metadata BLOB NOT NULL,
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)`),
      T('ai_checkpoint_write', `
  thread_id CHAR(36) NOT NULL,
  checkpoint_ns VARCHAR(100) NOT NULL DEFAULT '',
  checkpoint_id VARCHAR(64) NOT NULL,
  task_id VARCHAR(64) NOT NULL,
  idx INT NOT NULL,
  channel VARCHAR(100) NOT NULL,
  type VARCHAR(20) NOT NULL,
  value LONGBLOB NOT NULL,
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)`),
    ].join(';\n'));
  },
};
