import protobuf from 'protobufjs';
import rendezvousProto from './protos/rendezvous.proto?raw';
import messageProto from './protos/message.proto?raw';

const root = new protobuf.Root();
protobuf.parse(rendezvousProto, root, { keepCase: true });
protobuf.parse(messageProto, root, { keepCase: true });
root.resolveAll();

export const RendezvousMessageType = root.lookupType('hbb.RendezvousMessage');
export const IdPkType = root.lookupType('hbb.IdPk');
export const MessageType = root.lookupType('hbb.Message');

export function encodeRendezvous(payload: Record<string, any>): Uint8Array {
  const msg = RendezvousMessageType.create(payload);
  return RendezvousMessageType.encode(msg).finish();
}

export function decodeRendezvous(bytes: Uint8Array): Record<string, any> {
  const msg = RendezvousMessageType.decode(bytes);
  return RendezvousMessageType.toObject(msg, {
    defaults: false,
    bytes: Uint8Array,
    longs: Number,
    enums: Number,
  });
}

export function encodeMessage(payload: Record<string, any>): Uint8Array {
  const msg = MessageType.create(payload);
  return MessageType.encode(msg).finish();
}

export function decodeMessage(bytes: Uint8Array): Record<string, any> {
  const msg = MessageType.decode(bytes);
  return MessageType.toObject(msg, {
    defaults: false,
    bytes: Uint8Array,
    longs: Number,
    enums: Number,
  });
}

export function decodeIdPk(bytes: Uint8Array): {
  id: string;
  pk: Uint8Array;
  dtls_fingerprint?: string;
  kx_version?: number;
} {
  const msg = IdPkType.decode(bytes);
  const obj = IdPkType.toObject(msg, {
    defaults: true,
    bytes: Uint8Array,
  });
  return {
    id: String(obj.id || ''),
    pk: obj.pk instanceof Uint8Array ? obj.pk : new Uint8Array(),
    dtls_fingerprint: obj.dtls_fingerprint ? String(obj.dtls_fingerprint) : undefined,
    kx_version: typeof obj.kx_version === 'number' ? obj.kx_version : 0,
  };
}
