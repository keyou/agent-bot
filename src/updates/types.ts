export interface UpdateCheckSchedule {
  day: string;
  dueAt: number;
  checked: boolean;
  lastCheck?: { at: number; version?: string; error?: string; alpha: boolean };
}

export type UpdateNoticeStatus = "available" | "announcing" | "countdown" | "cancelled" | "preparing" | "scheduled" | "installing" | "completed" | "failed";

export interface UpdateNotice {
  version: string;
  currentVersion: string;
  userOpenId: string;
  token: string;
  notes: string;
  englishNotes?: string;
  resultPath?: string;
  unsupported?: boolean;
  status: UpdateNoticeStatus;
  messageId?: string;
  deadline?: number;
  error?: string;
}
