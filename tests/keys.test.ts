import { beforeAll, describe, expect, it, vi } from 'vitest';

let keyName: typeof import('../src/app/Commands').keyName;
beforeAll(async () => { vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {}, key: () => null, length: 0 }); vi.stubGlobal('matchMedia', undefined); ({ keyName } = await import('../src/app/Commands')); });
const name = (key: string, code: string, mods: Partial<KeyboardEvent> = {}) => keyName({ key, code, ...mods } as KeyboardEvent);

describe('names of keys', () => {
  it('follow the typed letter on Latin layouts', () => { expect(name('z', 'KeyZ', { ctrlKey: true })).toBe('Ctrl+Z'); expect(name('z', 'KeyW', { ctrlKey: true })).toBe('Ctrl+Z'); expect(name('Z', 'KeyZ', { metaKey: true, shiftKey: true })).toBe('Ctrl+Shift+Z'); });
  it('follow the place of the key on other layouts', () => { expect(name('я', 'KeyZ', { ctrlKey: true })).toBe('Ctrl+Z'); expect(name('å', 'KeyA', { altKey: true })).toBe('Alt+A'); expect(name('&', 'Digit1', { altKey: true })).toBe('Alt+1'); });
  it('keep the number pad and the named keys', () => { expect(name('1', 'Numpad1')).toBe('Numpad1'); expect(name('Enter', 'NumpadEnter')).toBe('Enter'); expect(name(' ', 'Space')).toBe('Space'); expect(name('Del', 'Delete')).toBe('Delete'); expect(name('ArrowLeft', 'ArrowLeft', { shiftKey: true })).toBe('Shift+ArrowLeft'); });
});
