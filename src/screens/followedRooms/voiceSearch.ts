import { Member, RoomMessageWire, WireRecord } from '../../types';
import { messageText } from '../../utils/data';
import { normalizePrivateMediaUrl } from '../../utils/mediaUrl';
import { classifyMedia, collectUrls, pickPlayableUrls } from './mediaUtils';
import { extraInfo, firstTextFrom, messageBody } from './messageUtils';
import { getRoomMessageSearchHaystack } from './roomDomain';

const messageVoiceUrlCache = new WeakMap<object, string>();

export function extractRoomVoiceUrl(item: RoomMessageWire): string {
  if (!item || typeof item !== 'object') return '';
  const hit = messageVoiceUrlCache.get(item);
  if (hit !== undefined) return hit;

  const body = messageBody(item);
  const ext = extraInfo(item);
  const text = messageText(item);
  const msgType = String(
    item.msgType || item.extMsgType || body.msgType || body.extMsgType || body.messageType || '',
  ).toUpperCase();
  const replyInfo = (body?.replyInfo ||
    body?.giftReplyInfo ||
    body?.reply ||
    body?.replay ||
    body?.replyGiftInfo ||
    ext?.replyInfo ||
    ext?.giftReplyInfo) as WireRecord | undefined;

  const hasVoicePayload = Boolean(
    /VOICE|AUDIO/.test(msgType) ||
    body?.voiceInfo ||
    body?.audioInfo ||
    body?.voice ||
    body?.giftReplyInfo?.voiceInfo ||
    body?.giftReplyInfo?.audioInfo ||
    ext?.voiceInfo ||
    ext?.audioInfo ||
    replyInfo?.voiceInfo ||
    replyInfo?.audioInfo ||
    replyInfo?.replyGiftInfo?.voiceInfo ||
    replyInfo?.replyGiftInfo?.audioInfo ||
    replyInfo?.replyGiftInfo?.voiceUrl ||
    replyInfo?.replyGiftInfo?.audioUrl,
  );

  let resolved = '';
  if (hasVoicePayload) {
    const explicit = firstTextFrom(
      [
        replyInfo,
        replyInfo?.replyGiftInfo,
        replyInfo?.voiceInfo,
        replyInfo?.audioInfo,
        body,
        body?.giftReplyInfo,
        body?.voiceInfo,
        body?.audioInfo,
        body?.voice,
        body?.attachment,
        ext?.voiceInfo,
        ext?.audioInfo,
        item,
      ],
      [
        'voiceUrl',
        'audioUrl',
        'url',
        'path',
        'mediaUrl',
        'voicePath',
        'audioPath',
        'fileUrl',
        'streamPath',
        'voiceInfo.voiceUrl',
        'voiceInfo.url',
        'audioInfo.audioUrl',
        'audioInfo.url',
        'voice.url',
        'attach.url',
        'attachment.url',
      ],
    );
    if (explicit) {
      resolved = normalizePrivateMediaUrl(explicit, 'mp4');
    }
  }

  if (!resolved) {
    const urls = pickPlayableUrls([item, ext, body, replyInfo], false);
    const candidate = urls[0] || '';
    if (candidate && classifyMedia(candidate, msgType, text, body) === 'audio') {
      resolved = candidate;
    } else {
      const allUrls: string[] = [];
      collectUrls(ext, allUrls);
      collectUrls(body, allUrls);
      if (replyInfo) collectUrls(replyInfo, allUrls);
      resolved = allUrls.find((u) => /\.(mp3|m4a|aac|amr|wav)(\?|$)/i.test(u)) || '';
    }
  }

  messageVoiceUrlCache.set(item, resolved);
  return resolved;
}

export function messageMatchesSearchQuery(
  item: RoomMessageWire,
  room: Member,
  qLower: string,
  transcriptsByUrl?: Record<string, { text?: string }>,
): boolean {
  if (!qLower) return true;
  if (getRoomMessageSearchHaystack(item, room).includes(qLower)) return true;
  if (!transcriptsByUrl) return false;
  const voiceUrl = extractRoomVoiceUrl(item);
  if (!voiceUrl) return false;
  const transcript = transcriptsByUrl[voiceUrl]?.text;
  return typeof transcript === 'string' && transcript.toLowerCase().includes(qLower);
}
