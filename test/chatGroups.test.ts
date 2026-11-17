import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatTitleIdResponse } from '../src/api/types.js';
import { groupChatsByDate } from '../src/tui/utils/chatGroups.js';

const at = (year: number, month: number, day: number, hour = 12) =>
  Math.floor(new Date(year, month, day, hour).getTime() / 1000);

const chat = (id: string, timestamp: number): ChatTitleIdResponse => ({
  id,
  title: id,
  created_at: timestamp,
  updated_at: timestamp,
});

describe('groupChatsByDate', () => {
  it('orders chats into today, yesterday, 7 days, 30 days, and month buckets', () => {
    const now = new Date(2026, 10, 17, 12);
    const chats = [
      chat('aug', at(2026, 7, 5)),
      chat('today', at(2026, 10, 17, 0)),
      chat('week', at(2026, 10, 10)),
      chat('month', at(2026, 9, 18)),
      chat('yesterday', at(2026, 10, 16, 23)),
      chat('sep', at(2026, 8, 20)),
      chat('old', at(2025, 11, 15)),
      chat('week2', at(2026, 10, 14)),
      chat('eight', at(2026, 10, 9)),
      chat('recent', at(2026, 9, 25)),
      chat('oct', at(2026, 9, 17)),
    ];

    const groups = groupChatsByDate(chats, now).map((group) => ({
      label: group.label,
      ids: group.chats.map((item) => item.id),
    }));

    assert.deepEqual(groups, [
      { label: 'Today', ids: ['today'] },
      { label: 'Yesterday', ids: ['yesterday'] },
      { label: 'Previous 7 Days', ids: ['week2', 'week'] },
      { label: 'Previous 30 Days', ids: ['eight', 'recent', 'month'] },
      { label: 'Oct', ids: ['oct'] },
      { label: 'Sep', ids: ['sep'] },
      { label: 'Aug', ids: ['aug'] },
      { label: 'Dec 2025', ids: ['old'] },
    ]);
  });

  it('returns no groups for an empty chat list', () => {
    assert.deepEqual(groupChatsByDate([], new Date(2026, 10, 17)), []);
  });
});
