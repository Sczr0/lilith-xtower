import { describe, expect, it } from 'vitest';
import { getAnnouncements, getAnnouncementsAsync, getSongUpdates, getSongUpdatesAsync } from '../parser';
import { getAllQA, getAllQAAsync } from '../../qa';

describe('async content getters parity', () => {
  it('getAnnouncementsAsync matches getAnnouncements', async () => {
    expect(await getAnnouncementsAsync()).toEqual(getAnnouncements());
  });

  it('getSongUpdatesAsync matches getSongUpdates', async () => {
    expect(await getSongUpdatesAsync()).toEqual(getSongUpdates());
  });

  it('getAllQAAsync matches getAllQA', async () => {
    const syncItems = getAllQA().map((item) => ({ ...item, createdAt: item.createdAt.slice(0, 19) }));
    const asyncItems = (await getAllQAAsync()).map((item) => ({ ...item, createdAt: item.createdAt.slice(0, 19) }));
    expect(asyncItems).toEqual(syncItems);
  });
});
