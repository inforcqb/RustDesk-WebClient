export type ThemeMode = 'dark' | 'light';

export type NavTab = 'connect' | 'online' | 'addressbook' | 'history' | 'settings';

export type TransportPreference = 'auto' | 'webrtc' | 'ws';

export type CodecPreference = 'auto' | 'av1' | 'h265' | 'h264' | 'vp9';

export type QualityPreset = 'balanced' | 'best' | 'low';

export type QualitySelection = QualityPreset | 'custom';

export type ActiveRouteKind =
  | 'connecting'
  | 'webrtc-p2p'
  | 'webrtc-relay'
  | 'wss-relay'
  | 'disconnected';

export interface UserProfile {
  name: string;
  email?: string;
  isAdmin: boolean;
  token: string;
  avatar?: string;
}

export interface ServerConfig {
  idServer: string;
  relayServer: string;
  apiServer: string;
  key: string;
  wsHost: string;
}

export interface PeerItem {
  id: string;
  hostname?: string;
  username?: string;
  os?: string;
  alias?: string;
  ip?: string;
  version?: string;
  online: boolean;
  lastOnline?: string;
  groupName?: string;
  tags?: string[];
  source: 'admin-all' | 'user-peers' | 'addressbook';
}

export interface HistoryEntry {
  id: string;
  alias?: string;
  hostname?: string;
  lastConnectedAt: number;
  lastRoute?: ActiveRouteKind;
  connectCount: number;
}

export interface SessionMetrics {
  route: ActiveRouteKind;
  codec: string;
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  rttMs: number;
  relayHost?: string;
  encoderFps?: number;
  targetBitrateKbps?: number;
  referenceBitrateKbps?: number;
  hostCodec?: string;
  lossPercent?: number;
  decodeQueueSize?: number;
}

export interface RemoteClipboardPayload {
  kind: 'text' | 'image';
  text?: string;
  imageUrl?: string;
  imageBytes?: Uint8Array;
  updatedAt: number;
}

export interface ConnectTarget {
  id: string;
  alias?: string;
  password?: string;
  rememberPassword?: boolean;
  shareToken?: string;
  transport: TransportPreference;
}
