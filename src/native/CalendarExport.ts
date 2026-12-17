import { NativeModules, Platform } from 'react-native';

export interface CalendarInsertPayload {
  title: string;
  startMs: number;
  endMs: number;
  location?: string;
  description?: string;
  allDay?: boolean;
}

type NativeCalendarExport = {
  insertEvent(
    title: string,
    startMs: number,
    endMs: number,
    location: string,
    description: string,
    allDay: boolean,
  ): Promise<boolean>;
};

const native: NativeCalendarExport | undefined =
  Platform.OS === 'android' || Platform.OS === 'ios'
    ? (NativeModules as any).CalendarExport
    : undefined;

export const isCalendarExportAvailable = !!native;

export async function insertCalendarEvent(payload: CalendarInsertPayload): Promise<boolean> {
  if (!native) throw new Error('当前平台暂不支持一键导出系统日历');
  return native.insertEvent(
    String(payload.title || '').trim(),
    Number(payload.startMs) || 0,
    Number(payload.endMs) || 0,
    String(payload.location || ''),
    String(payload.description || ''),
    Boolean(payload.allDay),
  );
}
