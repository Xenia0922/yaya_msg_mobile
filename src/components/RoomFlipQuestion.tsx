import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { usePalette, fontFamily } from '../theme';
import { normalizeUrl } from '../utils/data';
import { getRoomFlipUser, type RoomFlipUser } from '../services/roomFlipUser';
import { useI18n } from '../i18n';
import { NetworkImage } from './NetworkImage';
import { ScalePressable } from './Motion';
import { RichEmojiText } from './RichEmojiText';
import { AVATAR_THUMB_WIDTH } from '../utils/imageThumb';

export default function RoomFlipQuestion({
  question,
  questionId,
  answerId,
  token,
  mine,
  onOpenProfile,
}: {
  question: string;
  questionId: string;
  answerId: string;
  token: string;
  mine: boolean;
  onOpenProfile: (user: { id: string; name: string; avatar: string }) => void;
}) {
  const palette = usePalette();
  const { t } = useI18n();
  const { width: winWidth } = useWindowDimensions();
  const questionMaxWidth = Math.max(120, Math.floor((winWidth - 24) * 0.74) - 56);
  const [user, setUser] = useState<RoomFlipUser | null>(null);
  useEffect(() => {
    let active = true;
    setUser(null);
    if (token && questionId && answerId) {
      void getRoomFlipUser(token, questionId, answerId)
        .then((value) => {
          if (active) setUser(value);
        })
        .catch(() => {
          if (active) setUser(null);
        });
    }
    return () => {
      active = false;
    };
  }, [token, questionId, answerId]);
  const visible = user?.visibility === 'public' ? user : null;
  const name = user?.visibility === 'anonymous' ? t('匿名用户') : visible?.name || t('用户');
  const avatar = visible?.avatar ? normalizeUrl(visible.avatar) : '';
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: mine ? 'rgba(255,255,255,0.18)' : palette.fill2,
          borderLeftColor: mine ? palette.onTint : palette.tint,
        },
      ]}
    >
      <ScalePressable
        pressedScale={0.98}
        disabled={!visible?.userId}
        onPress={() => visible?.userId && onOpenProfile({ id: visible.userId, name, avatar })}
        style={styles.header}
      >
        {avatar ? (
          <NetworkImage
            source={{ uri: avatar }}
            style={styles.avatar}
            thumbnail={AVATAR_THUMB_WIDTH}
            fallback={false}
          />
        ) : null}
        <Text
          style={[
            styles.name,
            {
              color: mine
                ? palette.onTint
                : visible?.userId
                  ? palette.tint
                  : palette.labelSecondary,
            },
          ]}
        >
          {t('{name} · 翻牌提问', { name })}
        </Text>
      </ScalePressable>
      {question ? (
        <RichEmojiText
          text={question}
          style={[styles.question, { color: mine ? palette.onTint : palette.label }]}
          emojiSize={17}
          maxLineWidth={questionMaxWidth}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    padding: 9,
    borderLeftWidth: 3,
    borderRadius: 9,
    borderCurve: 'continuous',
    marginBottom: 7,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  avatar: { width: 20, height: 20, borderRadius: 10, borderCurve: 'continuous' },
  name: { fontSize: 12, fontFamily: fontFamily.system, fontWeight: '600' },
  question: { marginTop: 4, fontSize: 13, lineHeight: 18 },
});
