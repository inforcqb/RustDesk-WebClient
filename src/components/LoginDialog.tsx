import React, { useState } from 'react';
import { loginWithPassword } from '@/services/api';
import type { UserProfile } from '@/types';

interface LoginDialogProps {
  onSuccess: (user: UserProfile) => void;
  onClose: () => void;
}

export const LoginDialog: React.FC<LoginDialogProps> = ({ onSuccess, onClose }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) return;
    setLoading(true);
    setError('');
    try {
      const user = await loginWithPassword(username.trim(), password);
      onSuccess(user);
    } catch (err: any) {
      setError(err?.message || '登录失败，请检查用户名或密码');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog-card" onSubmit={handleSubmit} onClick={(e) => e.stopPropagation()}>
        <h2>登录 RustDesk 账号</h2>
        <p className="dialog-sub">登录后可访问在线客户端列表与个人地址簿。</p>

        <div className="field-group">
          <label>用户名</label>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="输入账号名"
            autoFocus
          />
        </div>

        <div className="field-group">
          <label>密码</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="输入密码"
          />
        </div>

        {error && (
          <div className="status-pill is-error" style={{ width: '100%', justifyContent: 'center', height: 'auto', padding: '8px 12px' }}>
            {error}
          </div>
        )}

        <div className="dialog-actions">
          <button type="button" className="btn-ghost" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn-primary" disabled={loading}>
            {loading ? '登录中...' : '登录'}
          </button>
        </div>
      </form>
    </div>
  );
};
