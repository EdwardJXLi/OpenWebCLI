import type { ChatTitleIdResponse } from '../../api/types.js';

export interface ChatDateGroup {
  key: string;
  label: string;
  chats: ChatTitleIdResponse[];
}

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const DAY_MS = 86_400_000;

export function groupChatsByDate(
  chats: ChatTitleIdResponse[],
  now: Date = new Date(),
): ChatDateGroup[] {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const sorted = [...chats].sort((a, b) => b.updated_at - a.updated_at);
  const groups: ChatDateGroup[] = [];

  for (const chat of sorted) {
    const updated = new Date(chat.updated_at * 1000);
    const dayStart = new Date(
      updated.getFullYear(),
      updated.getMonth(),
      updated.getDate(),
    ).getTime();
    const age = Math.round((todayStart - dayStart) / DAY_MS);

    let key: string;
    let label: string;
    if (age <= 0) {
      key = 'today';
      label = 'Today';
    } else if (age === 1) {
      key = 'yesterday';
      label = 'Yesterday';
    } else if (age <= 7) {
      key = 'previous-7-days';
      label = 'Previous 7 Days';
    } else if (age <= 30) {
      key = 'previous-30-days';
      label = 'Previous 30 Days';
    } else {
      key = `month-${updated.getFullYear()}-${updated.getMonth()}`;
      const month = MONTH_NAMES[updated.getMonth()]!;
      label = updated.getFullYear() === now.getFullYear()
        ? month
        : `${month} ${updated.getFullYear()}`;
    }

    const last = groups[groups.length - 1];
    if (last?.key === key) {
      last.chats.push(chat);
    } else {
      groups.push({ key, label, chats: [chat] });
    }
  }

  return groups;
}
