// Maps browser KeyboardEvent.key / code to RustDesk `hbb.ControlKey` enum values (message.proto:263-348).
const CONTROL_KEY_MAP: Record<string, number> = {
  Alt: 1,
  AltLeft: 1,
  Backspace: 2,
  CapsLock: 3,
  Control: 4,
  ControlLeft: 4,
  Delete: 5,
  ArrowDown: 6,
  End: 7,
  Escape: 8,
  F1: 9,
  F10: 10,
  F11: 11,
  F12: 12,
  F2: 13,
  F3: 14,
  F4: 15,
  F5: 16,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  Home: 21,
  ArrowLeft: 22,
  Meta: 23,
  MetaLeft: 23,
  PageDown: 25,
  PageUp: 26,
  Enter: 27,
  ArrowRight: 28,
  Shift: 29,
  ShiftLeft: 29,
  Space: 30,
  Tab: 31,
  ArrowUp: 32,
  // Numpad 0..9
  Numpad0: 33,
  Numpad1: 34,
  Numpad2: 35,
  Numpad3: 36,
  Numpad4: 37,
  Numpad5: 38,
  Numpad6: 39,
  Numpad7: 40,
  Numpad8: 41,
  Numpad9: 42,
  Pause: 46,
  PrintScreen: 57, // ControlKey.Snapshot
  Insert: 58,
  ScrollLock: 62, // ControlKey.Scroll
  NumLock: 63,
  MetaRight: 64, // ControlKey.RWin
  ContextMenu: 65, // ControlKey.Apps
  NumpadMultiply: 66,
  NumpadAdd: 67,
  NumpadSubtract: 68,
  NumpadDecimal: 69,
  NumpadDivide: 70,
  NumpadEqual: 71,
  NumpadEnter: 72,
  ShiftRight: 73, // ControlKey.RShift
  ControlRight: 74, // ControlKey.RControl
  AltRight: 75, // ControlKey.RAlt
  AudioVolumeMute: 76,
  AudioVolumeUp: 77,
  AudioVolumeDown: 78,
};

export interface RustDeskKeyPayload {
  control_key?: number;
  chr?: number;
  unicode?: number;
  modifiers?: number[];
}

export function mapBrowserKeyEvent(e: {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): RustDeskKeyPayload | null {
  const modifiers: number[] = [];
  if (e.ctrlKey) modifiers.push(4);
  if (e.altKey) modifiers.push(1);
  if (e.shiftKey) modifiers.push(29);
  if (e.metaKey) modifiers.push(23);

  const byCode = e.code ? CONTROL_KEY_MAP[e.code] : undefined;
  if (byCode !== undefined) {
    return { control_key: byCode, modifiers };
  }
  const byKey = CONTROL_KEY_MAP[e.key];
  if (byKey !== undefined) {
    return { control_key: byKey, modifiers };
  }
  if (e.key.length === 1) {
    const codePoint = e.key.codePointAt(0);
    if (codePoint !== undefined) {
      if (codePoint >= 0x20 && codePoint <= 0x7e) {
        return { chr: codePoint, modifiers };
      }
      return { unicode: codePoint, modifiers };
    }
  }
  return null;
}

export const CTRL_ALT_DEL_CONTROL_KEY = 100; // ControlKey.CtrlAltDel in message.proto
export const LOCK_SCREEN_CONTROL_KEY = 101; // ControlKey.LockScreen in message.proto
