-- GRD V2.1 baseline configuration. Idempotent for fresh and existing databases.
INSERT OR IGNORE INTO market_economy_config
(config_key,version,config_json,reason,actor_user_id,effective_at,created_at)
VALUES
('official_market_paused',1,'false','GRD V2.1 production baseline; P2P closed; 5 percent baseline tax',NULL,unixepoch(),unixepoch()),
('p2p_public_enabled',1,'false','GRD V2.1 production baseline; P2P closed; 5 percent baseline tax',NULL,unixepoch(),unixepoch()),
('p2p_policy_approved',1,'false','GRD V2.1 production baseline; P2P closed; 5 percent baseline tax',NULL,unixepoch(),unixepoch()),
('p2p_moderation_ready',1,'false','GRD V2.1 production baseline; P2P closed; 5 percent baseline tax',NULL,unixepoch(),unixepoch()),
('p2p_dispute_resolution_ready',1,'false','GRD V2.1 production baseline; P2P closed; 5 percent baseline tax',NULL,unixepoch(),unixepoch()),
('p2p_emergency_paused',1,'false','GRD V2.1 production baseline; P2P closed; 5 percent baseline tax',NULL,unixepoch(),unixepoch()),
('p2p_tax_bps',1,'500','GRD V2.1 production baseline; 5 percent P2P tax',NULL,unixepoch(),unixepoch()),
('p2p_settlement_hold_seconds',1,'86400','GRD V2.1 production baseline; 24 hour settlement hold',NULL,unixepoch(),unixepoch());

INSERT INTO admin_audit_logs
(id,actor_telegram_id,actor_role,action,target_type,target_id,old_value_json,new_value_json,reason,created_at)
SELECT lower(hex(randomblob(16))),'SYSTEM','SYSTEM','BASELINE_CONFIG_SEED','MARKET_CONFIG',
c.config_key,NULL,c.config_json,c.reason,c.created_at
FROM market_economy_config c
WHERE c.version=1
AND c.reason LIKE 'GRD V2.1 production baseline%'
AND NOT EXISTS (
 SELECT 1 FROM admin_audit_logs a
 WHERE a.action='BASELINE_CONFIG_SEED' AND a.target_id=c.config_key
);
