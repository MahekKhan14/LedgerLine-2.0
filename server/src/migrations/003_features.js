import { T } from './001_core.js';

export default {
  id: '003_features',
  async up({ exec }) {
    await exec([
      // A consecutive invoice number series per financial year (April to March). The row is locked while a number is taken, so there are no gaps.
      T('invoice_counters', `
  fy CHAR(7) NOT NULL PRIMARY KEY,
  last_no INT NOT NULL DEFAULT 0`),
      // Every attempt to deliver an invoice to a client, so "sent" always has evidence behind it.
      T('invoice_deliveries', `
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT NOT NULL,
  channel VARCHAR(10) NOT NULL,
  status VARCHAR(10) NOT NULL,
  to_email VARCHAR(190) NULL,
  subject VARCHAR(250) NULL,
  error VARCHAR(500) NULL,
  pdf_sha256 CHAR(64) NULL,
  note VARCHAR(500) NULL,
  by_user_id INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_deliv_invoice (invoice_id),
  CONSTRAINT ck_deliv_channel CHECK (channel IN ('email','manual')),
  CONSTRAINT ck_deliv_status CHECK (status IN ('sent','simulated','failed','recorded')),
  CONSTRAINT fk_deliv_invoice FOREIGN KEY (invoice_id) REFERENCES invoices(id)`),
      T('password_resets', `
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  token_hash CHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  used_at DATETIME NULL,
  ip VARCHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_reset_hash (token_hash),
  KEY idx_reset_user (user_id),
  CONSTRAINT fk_reset_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE`),
      // A personal Teams webhook (encrypted), so messages reach one person instead of a shared channel.
      'ALTER TABLE users ADD COLUMN teams_webhook TEXT NULL',
      // One-click reply links belong to the person they were sent to.
      'ALTER TABLE reply_tokens ADD COLUMN recipient_user_id INT NULL',
      'ALTER TABLE reply_tokens ADD COLUMN channel VARCHAR(20) NULL',
    ].join(';\n'));
  },
};
