import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { COSMETIC_CATALOG, DEFAULT_LOADOUT, type CosmeticItemId } from '../../src/config/cosmetics.ts';
import type { UserProfile } from '../../src/data/multiplayerService.ts';
import { equipAuthenticatedItem, unequipAuthenticatedSlot } from '../../src/lib/authClient.ts';
import { getGrab2dStyle } from '../../src/vfx/grabEffects2d.ts';
import { getInk2dEffect } from '../../src/vfx/inkEffects2d.tsx';

test('the client sends only an object ID and rejects unknown inventory objects and renderer presets', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    items: [{ id: 'wind_fan', description: '<ignored>' }, { id: 'wind_fan' }, { id: 'ink_steam' }, { id: 'boxing_gloves' }, null],
    achievements: [{ id: 'legacy_progress' }],
    equippedTorsoId: 'steam_kettle', equippedHeadId: 'wind_fan',
  }));
  const inventory = await equipAuthenticatedItem('session', 'wind_fan');
  const [url, request] = fetchMock.mock.calls[0].arguments as unknown as [string, RequestInit];
  assert.equal(url, '/api/inventory/equip');
  assert.equal(request.credentials, 'omit');
  assert.deepEqual(JSON.parse(String(request.body)), { itemId: 'wind_fan' });
  assert.deepEqual(inventory, { items: [{ id: 'wind_fan' }], equippedTorsoId: null, equippedHeadId: 'wind_fan' });
  await unequipAuthenticatedSlot('session', 'head');
  const [, clearRequest] = fetchMock.mock.calls[1].arguments as unknown as [string, RequestInit];
  assert.deepEqual(JSON.parse(String(clearRequest.body)), { itemId: null, slot: 'head' });
  assert.equal(getInk2dEffect('ink_steam').cover, 'steam');
  assert.equal(getInk2dEffect('steam_kettle').id, 'ink_classic');
  assert.equal(getGrab2dStyle('grab_cyclone').id, 'grab_cyclone');
  assert.equal(getGrab2dStyle('constructor').id, 'grab_classic');
});

test('the inventory browses locked previews without exposing progress and only allows changing owned equipment', async (t) => {
  const dom = new JSDOM('<!doctype html><button id="opener">Open</button><div id="root"></div>');
  const previous = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement, IS_REACT_ACT_ENVIRONMENT: Reflect.get(globalThis, 'IS_REACT_ACT_ENVIRONMENT') };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { InventoryModal } = await import('../../src/components/InventoryModal.tsx');
  const container = document.querySelector('#root')!;
  const root = createRoot(container);
  t.after(async () => {
    await React.act(() => root.unmount());
    Object.assign(globalThis, previous);
    dom.window.close();
  });

  const calls: CosmeticItemId[] = [];
  let closed = 0;
  const onClose = () => { closed++; };
  const profile: UserProfile = {
    ...DEFAULT_LOADOUT, id: 'discord:1', username: 'Climber', isAuthenticated: true, accentColor: '#ff5fa8',
    avatarDataUrl: null, elo: 500, peakElo: 500, rankedGames: 0, rankedWins: 0, equippedTorsoId: 'steam_kettle',
    inventoryItems: [{ id: 'steam_kettle' }, { id: 'wind_fan' }, { id: 'jade_coat' }, { id: 'amber_cap' }],
  };
  const render = (next = profile, loading = false, error: string | null = null) => React.act(() => {
    root.render(React.createElement(InventoryModal, {
      open: true, profile: next, loading, busyItemId: null, error, onClose, onEquip: (id) => calls.push(id),
    }));
  });
  const details = () => container.querySelector('#inventory-details');
  const equip = () => details()?.querySelector<HTMLButtonElement>('button');

  await render({ ...profile, inventoryItems: [] }, true);
  assert.ok(container.querySelector('[role=status]'));
  await render({ ...profile, inventoryItems: [] });
  assert.equal(container.querySelectorAll('button[aria-pressed]').length, COSMETIC_CATALOG.length);
  assert.doesNotMatch(container.textContent ?? '', /Thành tựu|Khách Quen|1\/3|Thưởng:/);
  assert.match(details()?.textContent ?? '', /Đúng 4 câu liên tiếp/);
  assert.equal(equip(), null);
  await render({ ...profile, inventoryItems: [] }, false, '<inventory error>');
  assert.equal(container.querySelector('[role=alert]')?.textContent, '<inventory error>');

  await render();
  assert.match(details()?.textContent ?? '', /Thân.*Ném mực.*thân tím nhạt/);
  assert.equal(equip()?.textContent, 'Tháo');
  await React.act(() => equip()?.click());
  assert.equal(calls.at(-1), 'steam_kettle');
  for (const [name, description, id] of [
    ['Quạt Cuồng Phong', /Đầu.*Túm.*Đòn gió xoáy/, 'wind_fan'],
    ['Áo Ngọc', /Thân.*vân đá 3D/, 'jade_coat'],
    ['Mũ Hổ Phách', /Đầu.*Mũ lưỡi trai hổ phách 3D/, 'amber_cap'],
  ] as const) {
    const item = container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
    assert.ok(item);
    await React.act(() => item.click());
    assert.equal(item.getAttribute('aria-pressed'), 'true');
    assert.match(details()?.textContent ?? '', description);
    assert.equal(equip()?.disabled, false);
    assert.doesNotMatch(details()?.textContent ?? '', /Mở khóa:/);
    await React.act(() => equip()?.click());
    assert.equal(calls.at(-1), id);
  }
  await React.act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Búa Tạ (Chưa mở)"]')?.click());
  assert.match(details()?.textContent ?? '', /Tìm 5 đáp án hiếm bậc 6/);
  assert.equal(equip(), null);
  await React.act(() => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true })); });
  assert.equal(closed, 1);
});