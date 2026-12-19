-- Local development database bootstrap (Fresh-Prod parity: app tables are created automatically by wtf-manage)
CREATE DATABASE IF NOT EXISTS `wtf_manage`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

CREATE DATABASE IF NOT EXISTS `keycloak`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'wtf_manage_dev'@'%' IDENTIFIED BY 'wtf_manage_dev';
GRANT ALL PRIVILEGES ON `wtf_manage`.* TO 'wtf_manage_dev'@'%';

CREATE USER IF NOT EXISTS 'keycloak'@'%' IDENTIFIED BY 'keycloak_dev';
GRANT ALL PRIVILEGES ON `keycloak`.* TO 'keycloak'@'%';

FLUSH PRIVILEGES;
