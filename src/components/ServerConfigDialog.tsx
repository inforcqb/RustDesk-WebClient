import React, { useState } from 'react';
import type { ServerConfig } from '@/types';

interface ServerConfigDialogProps {
  config: ServerConfig;
  onSave: (next: ServerConfig) => void;
  onClose: () => void;
}

export const ServerConfigDialog: React.FC<ServerConfigDialogProps> = ({
  config,
  onSave,
  onClose,
}) => {
  const [idServer, setIdServer] = useState(config.idServer);
  const [relayServer, setRelayServer] = useState(config.relayServer);
  const [key, setKey] = useState(config.key);
  const [wsHost, setWsHost] = useState(config.wsHost);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      ...config,
      idServer: idServer.trim(),
      relayServer: relayServer.trim(),
      key: key.trim(),
      wsHost: wsHost.trim(),
    });
    onClose();
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog-card" onSubmit={handleSubmit} onClick={(e) => e.stopPropagation()}>
        <h2>服务器配置</h2>
        <p className="dialog-sub">
          域名模式自动走 HTTPS 443 路径 <code>/ws/id</code> 与多节点 <code>/ws/relay</code>。
        </p>

        <div className="field-group">
          <label>ID 服务器（hbbs）</label>
          <input
            type="text"
            value={idServer}
            onChange={(e) => setIdServer(e.target.value)}
            placeholder="例如 help.example.com"
          />
        </div>

        <div className="field-group">
          <label>默认中继服务器（可选，多 Relay 由 hbbs 自动下发）</label>
          <input
            type="text"
            value={relayServer}
            onChange={(e) => setRelayServer(e.target.value)}
            placeholder="留空自动跟随 hbbs 分配"
          />
        </div>

        <div className="field-group">
          <label>服务器公钥 Key</label>
          <input
            type="text"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="Base64 Public Key"
          />
        </div>

        <div className="field-group">
          <label>自定义 WebSocket Host（可选覆盖）</label>
          <input
            type="text"
            value={wsHost}
            onChange={(e) => setWsHost(e.target.value)}
            placeholder="例如 wss://help.example.com"
          />
        </div>

        <div className="dialog-actions">
          <button type="button" className="btn-ghost" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn-primary">
            保存
          </button>
        </div>
      </form>
    </div>
  );
};
