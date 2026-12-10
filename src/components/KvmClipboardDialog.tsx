import React, { useRef, useState } from 'react';
import { Copy, Download, Image as ImageIcon, Keyboard, Send, X } from 'lucide-react';
import type { RemoteClipboardPayload } from '@/types';
import type { I18nKey } from '@/i18n';

interface KvmClipboardDialogProps {
  t: Record<I18nKey, string>;
  remoteClipboard: RemoteClipboardPayload | null;
  onSendText: (text: string) => void;
  onTypeText: (text: string) => void;
  onSendImagePng: (bytes: Uint8Array) => void;
  onClose: () => void;
}

async function fileToPngBytes(file: Blob): Promise<Uint8Array> {
  if (file.type === 'image/png') {
    return new Uint8Array(await file.arrayBuffer());
  }
  const bmp = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d');
  ctx?.drawImage(bmp, 0, 0);
  bmp.close();
  const pngBlob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png'),
  );
  if (!pngBlob) throw new Error('PNG conversion failed');
  return new Uint8Array(await pngBlob.arrayBuffer());
}

export const KvmClipboardDialog: React.FC<KvmClipboardDialogProps> = ({
  t,
  remoteClipboard,
  onSendText,
  onTypeText,
  onSendImagePng,
  onClose,
}) => {
  const [text, setText] = useState('');
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(''), 2200);
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const file = item.getAsFile();
        if (file) {
          try {
            const png = await fileToPngBytes(file);
            onSendImagePng(png);
            flash(`PNG (${Math.round(png.length / 1024)} KB)`);
          } catch {
            // ignore conversion errors
          }
        }
        return;
      }
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const png = await fileToPngBytes(file);
      onSendImagePng(png);
      flash(`PNG (${Math.round(png.length / 1024)} KB)`);
    } catch {
      // ignore
    } finally {
      e.target.value = '';
    }
  };

  const handleCopyRemote = async () => {
    if (!remoteClipboard) return;
    try {
      if (remoteClipboard.kind === 'text' && remoteClipboard.text !== undefined) {
        await navigator.clipboard.writeText(remoteClipboard.text);
        flash('OK');
      } else if (
        remoteClipboard.kind === 'image' &&
        remoteClipboard.imageBytes &&
        typeof ClipboardItem !== 'undefined'
      ) {
        const blob = new Blob([remoteClipboard.imageBytes as BlobPart], { type: 'image/png' });
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        flash('OK');
      }
    } catch {
      // ignore permission denial
    }
  };

  const handleSavePng = () => {
    if (!remoteClipboard?.imageUrl) return;
    const a = document.createElement('a');
    a.href = remoteClipboard.imageUrl;
    a.download = `rustdesk-clipboard-${Date.now()}.png`;
    a.click();
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        className="dialog-card"
        style={{ width: 'min(100%, 540px)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h2 style={{ margin: 0 }}>{t.clipboardTitle}</h2>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="field-group">
          <label>{t.sendToRemote}</label>
          <textarea
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => void handlePaste(e)}
            placeholder={t.clipTextPlaceholder}
            style={{
              width: '100%',
              padding: '12px 14px',
              borderRadius: 18,
              border: '1px solid var(--md-card-outline)',
              background: 'var(--md-surface-container-high)',
              resize: 'vertical',
              outline: 'none',
              fontSize: 14,
            }}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
            <button
              type="button"
              className="btn-primary"
              style={{ height: 34, fontSize: 13 }}
              disabled={!text}
              onClick={() => {
                onSendText(text);
                flash('OK');
              }}
            >
              <Send size={14} />
              <span>{t.sendClipText}</span>
            </button>
            <button
              type="button"
              className="btn-tonal"
              style={{ height: 34, fontSize: 13 }}
              disabled={!text}
              onClick={() => {
                onTypeText(text);
                flash('OK');
              }}
            >
              <Keyboard size={14} />
              <span>{t.typeText}</span>
            </button>
            <button
              type="button"
              className="btn-tonal"
              style={{ height: 34, fontSize: 13 }}
              onClick={() => fileRef.current?.click()}
            >
              <ImageIcon size={14} />
              <span>{t.pickImage}</span>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              onChange={(e) => void handleFileChange(e)}
            />
            {notice && <span className="status-pill is-online">{notice}</span>}
          </div>
        </div>

        <div className="field-group" style={{ marginTop: 18, marginBottom: 0 }}>
          <label>{t.remoteClipboard}</label>
          {!remoteClipboard ? (
            <div
              style={{
                padding: '16px',
                borderRadius: 16,
                background: 'var(--md-surface-container-high)',
                color: 'var(--md-text-3)',
                fontSize: 13,
                textAlign: 'center',
              }}
            >
              {t.noRemoteClip}
            </div>
          ) : remoteClipboard.kind === 'image' && remoteClipboard.imageUrl ? (
            <div
              style={{
                padding: 12,
                borderRadius: 16,
                background: 'var(--md-surface-container-high)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <img
                src={remoteClipboard.imageUrl}
                alt="remote clipboard"
                style={{ maxHeight: 220, objectFit: 'contain', borderRadius: 10 }}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn-tonal"
                  style={{ height: 32, fontSize: 12.5 }}
                  onClick={() => void handleCopyRemote()}
                >
                  <Copy size={13} />
                  <span>{t.copyLocal}</span>
                </button>
                <button
                  type="button"
                  className="btn-tonal"
                  style={{ height: 32, fontSize: 12.5 }}
                  onClick={handleSavePng}
                >
                  <Download size={13} />
                  <span>{t.savePng}</span>
                </button>
              </div>
            </div>
          ) : (
            <div
              style={{
                padding: 12,
                borderRadius: 16,
                background: 'var(--md-surface-container-high)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <pre
                style={{
                  margin: 0,
                  maxHeight: 160,
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  fontSize: 13,
                  fontFamily: 'var(--md-font-mono)',
                }}
              >
                {remoteClipboard.text}
              </pre>
              <div>
                <button
                  type="button"
                  className="btn-tonal"
                  style={{ height: 32, fontSize: 12.5 }}
                  onClick={() => void handleCopyRemote()}
                >
                  <Copy size={13} />
                  <span>{t.copyLocal}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
