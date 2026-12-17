import React from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useI18n } from '../i18n';
import { fontFamily, radii, radiiAlias, usePalette } from '../theme';
import type { RoomGateInfo } from '../utils/roomGate';
import { ScalePressable } from './Motion';

export interface RoomGateCardProps {
  gate: Exclude<RoomGateInfo, { kind: 'open' }>;
  answer: string;
  onChangeAnswer: (value: string) => void;
  submitting: boolean;
  error: string;
  onSubmitAnswer: () => void;
  onRetry: () => void;
  onBackToBig?: () => void;
  bottomPadding?: number;
  scrollable?: boolean;
}

function gateIconName(
  kind: Exclude<RoomGateInfo, { kind: 'open' }>['kind'],
):
  'key-variant' | 'gift-outline' | 'shield-lock-outline' | 'alert-circle-outline' | 'lock-outline' {
  if (kind === 'question') return 'key-variant';
  if (kind === 'gift') return 'gift-outline';
  if (kind === 'guard') return 'shield-lock-outline';
  if (kind === 'missing') return 'alert-circle-outline';
  return 'lock-outline';
}

export function RoomGateCard({
  gate,
  answer,
  onChangeAnswer,
  submitting,
  error,
  onSubmitAnswer,
  onRetry,
  onBackToBig,
  bottomPadding = 24,
  scrollable = true,
}: RoomGateCardProps) {
  const palette = usePalette();
  const { t } = useI18n();

  const titleText =
    gate.kind === 'question'
      ? t('小房间暗号验证')
      : gate.kind === 'gift' || gate.kind === 'guard'
        ? t('暂未满足小房间进入条件')
        : gate.kind === 'missing'
          ? t('小房间已失效或不存在')
          : t('暂无权限访问该小房间');

  if (!scrollable) {
    return (
      <View style={[styles.compactWrap, { paddingBottom: bottomPadding }]}>
        <View
          style={[
            styles.compactCard,
            {
              backgroundColor: palette.surfaceGlassStrong,
              borderColor: palette.hairline,
            },
          ]}
        >
          {gate.kind === 'question' ? (
            <>
              <View style={styles.compactHeaderRow}>
                <View style={[styles.compactBadge, { backgroundColor: palette.tintSoft }]}>
                  <MaterialCommunityIcons name="key-variant" size={11} color={palette.tint} />
                  <Text style={[styles.compactBadgeText, { color: palette.tint }]}>
                    {t('暗号')}
                  </Text>
                </View>
                <Text
                  style={[styles.compactQuestion, { color: palette.label }]}
                  numberOfLines={2}
                  ellipsizeMode="tail"
                >
                  {gate.question || gate.rawMessage}
                </Text>
              </View>
              <View style={styles.compactInputRow}>
                <TextInput
                  style={[
                    styles.compactInput,
                    {
                      backgroundColor: palette.surface,
                      borderColor: error ? palette.danger : palette.innerStroke,
                      color: palette.label,
                    },
                  ]}
                  placeholder={t('请输入暗号答案')}
                  placeholderTextColor={palette.labelTertiary}
                  value={answer}
                  onChangeText={onChangeAnswer}
                  editable={!submitting}
                  returnKeyType="done"
                  onSubmitEditing={onSubmitAnswer}
                />
                <ScalePressable
                  pressedScale={0.96}
                  disabled={submitting}
                  onPress={onSubmitAnswer}
                  style={[
                    styles.compactVerifyBtn,
                    {
                      backgroundColor: palette.tint,
                      opacity: submitting ? 0.7 : 1,
                    },
                  ]}
                >
                  {submitting ? <ActivityIndicator size="small" color={palette.onTint} /> : null}
                  <Text style={[styles.compactVerifyText, { color: palette.onTint }]}>
                    {t('验证')}
                  </Text>
                </ScalePressable>
              </View>
              {error ? (
                <Text style={[styles.compactError, { color: palette.danger }]}>{error}</Text>
              ) : null}
            </>
          ) : (
            <View style={styles.compactStatusRow}>
              <MaterialCommunityIcons
                name={gateIconName(gate.kind)}
                size={16}
                color={palette.tint}
              />
              <View style={styles.compactStatusCopy}>
                <Text
                  style={[styles.compactStatusTitle, { color: palette.label }]}
                  numberOfLines={1}
                >
                  {titleText}
                </Text>
                {gate.message ? (
                  <Text
                    style={[styles.compactStatusDesc, { color: palette.labelSecondary }]}
                    numberOfLines={2}
                  >
                    {gate.message}
                  </Text>
                ) : null}
              </View>
              <ScalePressable
                pressedScale={0.96}
                onPress={onRetry}
                style={[styles.compactRetryBtn, { backgroundColor: palette.tint }]}
              >
                <Text style={[styles.compactRetryText, { color: palette.onTint }]}>
                  {t('重试')}
                </Text>
              </ScalePressable>
            </View>
          )}
        </View>
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={[styles.wrap, { paddingBottom: bottomPadding }]}
      keyboardShouldPersistTaps="handled"
    >
      <View
        style={[
          styles.card,
          {
            backgroundColor: palette.surfaceGlassStrong,
            borderColor: palette.hairline,
          },
        ]}
      >
        <View style={[styles.iconWrap, { backgroundColor: palette.tintSoft }]}>
          <MaterialCommunityIcons name={gateIconName(gate.kind)} size={24} color={palette.tint} />
        </View>

        <Text style={[styles.title, { color: palette.label }]}>{titleText}</Text>

        {gate.kind === 'question' ? (
          <>
            <View
              style={[
                styles.questionBox,
                {
                  backgroundColor: palette.fill2,
                  borderColor: palette.hairline,
                },
              ]}
            >
              <Text style={[styles.questionLabel, { color: palette.labelSecondary }]}>
                {t('验证问题')}
              </Text>
              <Text style={[styles.questionText, { color: palette.label }]}>
                {gate.question || gate.rawMessage}
              </Text>
            </View>
            <TextInput
              style={[
                styles.input,
                {
                  backgroundColor: palette.surface,
                  borderColor: error ? palette.danger : palette.innerStroke,
                  color: palette.label,
                },
              ]}
              placeholder={t('请输入暗号答案')}
              placeholderTextColor={palette.labelTertiary}
              value={answer}
              onChangeText={onChangeAnswer}
              editable={!submitting}
              returnKeyType="done"
              onSubmitEditing={onSubmitAnswer}
            />
            {error ? (
              <Text style={[styles.errorText, { color: palette.danger }]}>{error}</Text>
            ) : null}
            <View style={styles.actions}>
              <ScalePressable
                pressedScale={0.96}
                disabled={submitting}
                onPress={onSubmitAnswer}
                style={[
                  styles.primaryBtn,
                  {
                    backgroundColor: palette.tint,
                    opacity: submitting ? 0.7 : 1,
                  },
                ]}
              >
                {submitting ? <ActivityIndicator size="small" color={palette.onTint} /> : null}
                <Text style={[styles.primaryBtnText, { color: palette.onTint }]}>
                  {t('验证并进入')}
                </Text>
              </ScalePressable>
              {onBackToBig ? (
                <ScalePressable
                  pressedScale={0.96}
                  disabled={submitting}
                  onPress={onBackToBig}
                  style={[
                    styles.secondaryBtn,
                    {
                      backgroundColor: palette.surface,
                      borderColor: palette.innerStroke,
                    },
                  ]}
                >
                  <Text style={[styles.secondaryBtnText, { color: palette.label }]}>
                    {t('返回大房间')}
                  </Text>
                </ScalePressable>
              ) : null}
            </View>
          </>
        ) : (
          <>
            <Text style={[styles.desc, { color: palette.labelSecondary }]}>{gate.message}</Text>
            <View style={styles.actions}>
              <ScalePressable
                pressedScale={0.96}
                onPress={onRetry}
                style={[styles.primaryBtn, { backgroundColor: palette.tint }]}
              >
                <Text style={[styles.primaryBtnText, { color: palette.onTint }]}>
                  {t('重新检查权限')}
                </Text>
              </ScalePressable>
              {onBackToBig ? (
                <ScalePressable
                  pressedScale={0.96}
                  onPress={onBackToBig}
                  style={[
                    styles.secondaryBtn,
                    {
                      backgroundColor: palette.surface,
                      borderColor: palette.innerStroke,
                    },
                  ]}
                >
                  <Text style={[styles.secondaryBtnText, { color: palette.label }]}>
                    {t('返回大房间')}
                  </Text>
                </ScalePressable>
              ) : null}
            </View>
          </>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  compactWrap: {
    width: '100%',
    paddingHorizontal: 10,
    paddingTop: 4,
  },
  compactCard: {
    width: '100%',
    maxWidth: 260,
    alignSelf: 'center',
    borderRadius: radii.md,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 9,
    paddingVertical: 7,
    gap: 5,
  },
  compactHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  compactBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderCurve: 'continuous',
  },
  compactBadgeText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  compactQuestion: {
    flex: 1,
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 17,
  },
  compactInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  compactInput: {
    flex: 1,
    height: 34,
    borderRadius: 10,
    borderCurve: 'continuous',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 0,
    fontSize: 13,
    fontFamily: fontFamily.system,
    textAlignVertical: 'center',
    includeFontPadding: false,
  },
  compactVerifyBtn: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  compactVerifyText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  compactError: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 14,
  },
  compactStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  compactStatusCopy: {
    flex: 1,
    gap: 1,
  },
  compactStatusTitle: {
    fontSize: 12.5,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  compactStatusDesc: {
    fontSize: 11.5,
    fontFamily: fontFamily.system,
    lineHeight: 15,
  },
  compactRetryBtn: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 9,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  compactRetryText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  scroll: { flex: 1 },
  wrap: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingTop: 20,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    borderRadius: radii.lg,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 20,
    paddingVertical: 22,
    alignItems: 'center',
    gap: 12,
  },
  iconWrap: {
    width: 48,
    height: 48,
    borderRadius: 24,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '800',
    textAlign: 'center',
  },
  questionBox: {
    width: '100%',
    borderRadius: radiiAlias.cardCompact,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 4,
  },
  questionLabel: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  questionText: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '600',
    lineHeight: 20,
  },
  input: {
    width: '100%',
    height: 42,
    borderRadius: radiiAlias.input,
    borderCurve: 'continuous',
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 0,
    fontSize: 14,
    fontFamily: fontFamily.system,
    textAlignVertical: 'center',
    includeFontPadding: false,
  },
  errorText: {
    width: '100%',
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  desc: {
    fontSize: 13.5,
    fontFamily: fontFamily.system,
    lineHeight: 20,
    textAlign: 'center',
  },
  actions: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 4,
  },
  primaryBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
  },
  primaryBtnText: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '800',
  },
  secondaryBtn: {
    flex: 1,
    minHeight: 42,
    borderRadius: radiiAlias.button,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  secondaryBtnText: {
    fontSize: 14,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
});
