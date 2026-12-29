-- Run once as a MySQL administrator (for example: mysql -u root -p < scripts/mysql-setup.sql).
-- Then put the same details in server/.env as DB_NAME, DB_USER and DB_PASSWORD.
-- Change the password below first.

CREATE DATABASE IF NOT EXISTS ledgerline CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'ledgerline'@'%' IDENTIFIED BY 'CHANGE-THIS-PASSWORD';
-- Everything inside the Ledgerline database, and nothing outside it.
GRANT ALL PRIVILEGES ON ledgerline.* TO 'ledgerline'@'%';

-- Optional, for "npm run drill" (proves a backup restores): lets that user make and remove scratch copies named ledgerline_drill_*.
GRANT ALL PRIVILEGES ON `ledgerline\_drill\_%`.* TO 'ledgerline'@'%';

-- Optional, for "npm test" on a development machine: a separate database the tests may drop and recreate. Never point this at real data.
CREATE DATABASE IF NOT EXISTS ledgerline_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON ledgerline_test.* TO 'ledgerline'@'%';
GRANT ALL PRIVILEGES ON `ledgerline\_test\_drill\_%`.* TO 'ledgerline'@'%';
FLUSH PRIVILEGES;
