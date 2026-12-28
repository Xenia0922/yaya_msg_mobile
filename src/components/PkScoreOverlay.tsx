import React, { useEffect, useRef, useState } from 'react';
import {
  AppState,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import Animated, {
  cancelAnimation,
  FadeIn,
  FadeOut,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { useI18n } from '../i18n';
import { useAccessibilityPrefs } from '../hooks/useAccessibilityPrefs';
import { APPLE_DURATION } from '../theme/motion';
import { normalizeUrl } from '../utils/data';
import { pkScores, type PkScoreMember } from '../utils/pkScores';

export interface PkScoreOverlayProps {
  users: Record<string, unknown>[];
  hostId: string;
  top: number;
  countdownMs?: number;
  status?: 'active' | 'result' | 'mic';
  topUserInfo?: Record<string, unknown> | null;
  onDismissResult?: () => void;
}

const RED_ACCENT = '#FF737D';
const RED_TEXT = '#FFADB4';
const BLUE_ACCENT = '#68ADFF';
const BLUE_TEXT = '#A1D2FF';
const GOLD = '#FFD666';
const SILVER = '#D9DCE3';
const BRONZE = '#E0A574';

function formatPoints(n: number | null): string {
  return n == null ? '—' : n.toLocaleString();
}

function formatShortPoints(n: number | null): string {
  if (n == null) return '—';
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return n.toLocaleString();
}

function formatCountdown(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function safeAvatarUri(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const url = /^avatar\//i.test(s) ? normalizeUrl(`/${s}`) : normalizeUrl(s);
  return /^https?:\/\//i.test(url) ? url : '';
}

function rankColor(rank: number): string {
  if (rank === 1) return GOLD;
  if (rank === 2) return SILVER;
  if (rank === 3) return BRONZE;
  return '#B8BCC8';
}

function PkAvatar({
  uri,
  name,
  ringColor,
  size = 22,
}: {
  uri: string;
  name: string;
  ringColor: string;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [uri]);
  const initial = (name || '?').trim().charAt(0).toUpperCase() || '?';
  const radius = size / 2;
  return (
    <View
      style={[
        styles.avatarRing,
        {
          width: size + 3,
          height: size + 3,
          borderRadius: (size + 3) / 2,
          borderColor: ringColor,
        },
      ]}
    >
      {uri && !failed ? (
        <Image
          source={{ uri }}
          onError={() => setFailed(true)}
          style={{ width: size, height: size, borderRadius: radius }}
        />
      ) : (
        <View style={[styles.avatarFallback, { width: size, height: size, borderRadius: radius }]}>
          <Text style={styles.avatarFallbackText}>{initial}</Text>
        </View>
      )}
    </View>
  );
}

function CountdownBadge({ remainSec, reduceMotion }: { remainSec: number; reduceMotion: boolean }) {
  const urgent = remainSec > 0 && remainSec <= 10;
  const [appActive, setAppActive] = useState(() => AppState.currentState === 'active');
  const pulse = useSharedValue(1);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      setAppActive(next === 'active');
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (urgent && !reduceMotion && appActive) {
      pulse.value = withRepeat(withTiming(0.45, { duration: 480 }), -1, true);
    } else {
      cancelAnimation(pulse);
      pulse.value = 1;
    }
    return () => {
      cancelAnimation(pulse);
    };
  }, [appActive, pulse, reduceMotion, urgent]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
  }));

  return (
    <Animated.View style={[styles.timerPill, urgent && styles.timerPillUrgent, animStyle]}>
      <Text style={[styles.timerText, urgent && styles.timerTextUrgent]}>
        {formatCountdown(remainSec)}
      </Text>
    </Animated.View>
  );
}

export function PkScoreOverlay({
  users,
  hostId,
  top,
  countdownMs,
  status = 'active',
  topUserInfo,
  onDismissResult,
}: PkScoreOverlayProps) {
  const { t } = useI18n();
  const { reduceMotion, reduceTransparency } = useAccessibilityPrefs();
  const { width, height, fontScale } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const maxHeight = Math.max(112, height - top - bottom - 68);
  const compact = Math.min(width - 24, 400) / Math.max(1, fontScale) < 300;
  const [expanded, setExpanded] = useState(status === 'mic' && users.length <= 2);
  const prevStatusRef = useRef(status);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (prevStatusRef.current === status) return;
    prevStatusRef.current = status;
    setExpanded(status === 'mic' && users.length <= 2);
  }, [status, users.length]);

  const hasUsers = Array.isArray(users) && users.length > 0;
  const hasTimer =
    hasUsers && status !== 'result' && typeof countdownMs === 'number' && countdownMs > 0;
  useEffect(() => {
    if (!hasTimer || typeof countdownMs !== 'number') return undefined;
    let id: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (id) {
        clearInterval(id);
        id = null;
      }
    };
    const start = () => {
      const cur = Date.now();
      setNowMs(cur);
      if (cur >= countdownMs) {
        stop();
        return;
      }
      if (!id && AppState.currentState === 'active') {
        id = setInterval(() => {
          const tick = Date.now();
          setNowMs(tick);
          if (tick >= countdownMs) stop();
        }, 1000);
      }
    };
    start();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') start();
      else stop();
    });
    return () => {
      stop();
      sub.remove();
    };
  }, [countdownMs, hasTimer]);

  const { red, blue, grouped, canDetermineOutcome, ranked, leaderValue, hostRank } = pkScores(
    users,
    hostId,
  );
  const isResult = status === 'result';

  const mvpName = String(
    topUserInfo?.userName || topUserInfo?.nickname || topUserInfo?.nickName || '',
  ).trim();
  const mvpAvatar = safeAvatarUri(
    topUserInfo?.userAvatar || topUserInfo?.avatar || topUserInfo?.headImg,
  );

  if (!ranked.length && !(isResult && mvpName)) return null;

  const redTeamId = grouped ? red.rows[0]?.team : undefined;
  const total = (red.total ?? 0) + (blue.total ?? 0);
  const ratio = red.total != null && blue.total != null && total > 0 ? red.total / total : 0.5;
  const leader = ranked[0] ?? null;
  const remainSec =
    hasTimer && countdownMs ? Math.max(0, Math.ceil((countdownMs - nowMs) / 1000)) : null;
  const surfaceBg = reduceTransparency ? '#15151C' : 'rgba(13,13,20,0.80)';

  if (!isResult && leader?.value == null) {
    return (
      <View pointerEvents="none" style={[styles.outer, { top }]}>
        <View style={[styles.pillCard, { backgroundColor: surfaceBg }]}>
          <View style={styles.pillPressable}>
            <Text style={styles.pkBadgeText}>{status === 'mic' ? t('连麦') : 'PK'}</Text>
            <Text style={styles.leaderName}>{t('暂无公开分数')}</Text>
          </View>
        </View>
      </View>
    );
  }

  const renderTugBar = (height = 3) =>
    red.total === null || blue.total === null ? null : (
      <View style={[styles.track, { height, borderRadius: height / 2 }]}>
        <Animated.View
          layout={reduceMotion ? undefined : LinearTransition.duration(220)}
          style={[styles.trackRedFill, { width: `${Math.max(0, Math.min(100, ratio * 100))}%` }]}
        />
      </View>
    );

  if (isResult) {
    let outcomeLabel = t('PK 已结束');
    let outcomeColor = GOLD;
    if (grouped && red.total != null && blue.total != null) {
      if (red.total > blue.total) {
        outcomeLabel = t('红方胜');
        outcomeColor = RED_TEXT;
      } else if (blue.total > red.total) {
        outcomeLabel = t('蓝方胜');
        outcomeColor = BLUE_TEXT;
      } else {
        outcomeLabel = t('平局');
        outcomeColor = GOLD;
      }
    } else if (canDetermineOutcome && leader) {
      outcomeLabel = leader.tied ? t('并列') : `#1 ${leader.name} ${t('胜出')}`;
    }

    return (
      <View pointerEvents="box-none" style={[styles.outer, { top }]}>
        <Animated.View
          entering={reduceMotion ? undefined : FadeIn.duration(APPLE_DURATION.enter)}
          exiting={reduceMotion ? undefined : FadeOut.duration(140)}
          style={[styles.resultCard, { backgroundColor: surfaceBg, maxHeight }]}
          accessible={false}
        >
          <View style={styles.resultHeader}>
            <View style={styles.resultTitleGroup}>
              <MaterialCommunityIcons
                name={canDetermineOutcome ? 'trophy' : 'flag-checkered'}
                size={16}
                color={outcomeColor}
              />
              <Text style={[styles.resultOutcome, { color: outcomeColor }]} numberOfLines={1}>
                {outcomeLabel}
              </Text>
            </View>
            {onDismissResult ? (
              <Pressable
                onPress={onDismissResult}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={t('关闭 PK 结果')}
                style={styles.iconBtn}
              >
                <MaterialCommunityIcons name="close" size={16} color="#E2E5EE" />
              </Pressable>
            ) : null}
          </View>
          <ScrollView bounces={false} contentContainerStyle={styles.resultContent}>
            {grouped ? (
              <View style={[styles.resultTotals, compact && styles.stack]}>
                <Text style={[styles.sideScore, { color: RED_TEXT }]}>
                  {t('红')} {formatPoints(red.total)}
                </Text>
                {!compact ? <View style={styles.resultBarWrap}>{renderTugBar(3)}</View> : null}
                <Text style={[styles.sideScore, { color: BLUE_TEXT }]}>
                  {t('蓝')} {formatPoints(blue.total)}
                </Text>
              </View>
            ) : null}
            {!grouped || !canDetermineOutcome
              ? ranked
                  .filter((member) =>
                    canDetermineOutcome ? member.rank === 1 : member.value !== null,
                  )
                  .map((member) => (
                    <View key={member.id} style={styles.resultWinnerRow}>
                      <PkAvatar
                        uri={safeAvatarUri(member.avatar)}
                        name={member.name}
                        ringColor={canDetermineOutcome ? GOLD : SILVER}
                        size={22}
                      />
                      <Text style={styles.resultWinnerName} numberOfLines={1}>
                        {member.name}
                      </Text>
                      <Text style={styles.scoreText}>{formatPoints(member.value)}</Text>
                    </View>
                  ))
              : null}
            {mvpName ? (
              <View style={styles.mvpRow}>
                <Text style={styles.mvpLabel}>{t('最佳贡献')}</Text>
                <PkAvatar
                  uri={mvpAvatar}
                  name={mvpName}
                  ringColor="rgba(255,214,102,0.7)"
                  size={18}
                />
                <Text style={styles.mvpName} numberOfLines={1}>
                  {mvpName}
                </Text>
              </View>
            ) : null}
          </ScrollView>
        </Animated.View>
      </View>
    );
  }

  const rowA11yLabel = (m: PkScoreMember) => {
    const isRed = grouped && m.team === redTeamId;
    const rankPart = m.value === null ? '' : t('第 {rank} 名', { rank: m.rank });
    const tiePart = m.value !== null && m.tied ? t('，并列') : '';
    const sidePart = grouped ? (isRed ? t('，红方') : t('，蓝方')) : '';
    const hostPart = m.isHost ? t('，主播') : '';
    const scorePart =
      m.value !== null ? t('，{score} 分', { score: formatPoints(m.value) }) : t('，暂无分数');
    return `${[rankPart + tiePart, m.name].filter(Boolean).join('，')}${sidePart}${hostPart}${scorePart}`;
  };

  if (!expanded) {
    const summary = [
      grouped && t('红') + ' ' + formatPoints(red.total),
      grouped && t('蓝') + ' ' + formatPoints(blue.total),
      leader && rowA11yLabel(leader),
      hostRank !== null && !leader?.isHost && t('主') + ' ' + t('第 {rank} 名', { rank: hostRank }),
    ]
      .filter(Boolean)
      .join('，');
    return (
      <View pointerEvents="box-none" style={[styles.outer, { top }]}>
        <Animated.View
          entering={reduceMotion ? undefined : FadeIn.duration(APPLE_DURATION.enter)}
          exiting={reduceMotion ? undefined : FadeOut.duration(140)}
          style={[styles.pillCard, { backgroundColor: surfaceBg }]}
        >
          <Pressable
            onPress={() => setExpanded(true)}
            accessibilityRole="button"
            accessibilityLabel={status === 'mic' ? t('展开连麦榜单') : t('展开 PK 榜单')}
            accessibilityValue={{ text: summary }}
            accessibilityState={{ expanded: false }}
            style={styles.pillPressable}
          >
            <View style={styles.pillContent}>
              {grouped ? (
                <View style={styles.pillTopRow}>
                  <Text style={[styles.pillSideText, { color: RED_TEXT }]}>
                    {t('红')} {formatShortPoints(red.total)}
                  </Text>
                  <View style={styles.pillBarWrap}>{renderTugBar(3)}</View>
                  <Text style={[styles.pillSideText, { color: BLUE_TEXT }]}>
                    {t('蓝')} {formatShortPoints(blue.total)}
                  </Text>
                </View>
              ) : null}
              <View style={[styles.pillBottomRow, compact && styles.wrap]}>
                {leader ? (
                  <View style={[styles.leaderChip, compact && styles.fullLine]}>
                    <MaterialCommunityIcons name="crown" size={12} color={GOLD} />
                    <Text style={styles.leaderRank}>#{leader.rank}</Text>
                    <Text style={styles.leaderName} numberOfLines={1}>
                      {leader.name}
                    </Text>
                    <Text style={styles.leaderScore}>{formatShortPoints(leader.value)}</Text>
                  </View>
                ) : null}
                {remainSec !== null ? (
                  <CountdownBadge remainSec={remainSec} reduceMotion={reduceMotion} />
                ) : null}
                {hostRank !== null ? (
                  <View style={styles.hostRankChip}>
                    <Text style={styles.hostRankText}>
                      {t('主')} #{hostRank}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
            <View style={styles.chevronWrap} hitSlop={8}>
              <MaterialCommunityIcons name="chevron-down" size={18} color="#E2E5EE" />
            </View>
          </Pressable>
        </Animated.View>
      </View>
    );
  }

  return (
    <View pointerEvents="box-none" style={[styles.outer, { top }]}>
      <Animated.View
        entering={reduceMotion ? undefined : FadeIn.duration(APPLE_DURATION.enter)}
        exiting={reduceMotion ? undefined : FadeOut.duration(140)}
        style={[styles.expandedCard, { backgroundColor: surfaceBg, maxHeight }]}
      >
        <View style={styles.expandedHeader}>
          <View style={styles.expandedTitleRow}>
            <Text style={styles.pkBadgeText}>{status === 'mic' ? t('连麦') : 'PK'}</Text>
            {remainSec !== null ? (
              <CountdownBadge remainSec={remainSec} reduceMotion={reduceMotion} />
            ) : null}
            {grouped ? (
              <Text style={styles.headerMatchup} numberOfLines={1}>
                <Text style={{ color: RED_TEXT }}>
                  {t('红')} {formatShortPoints(red.total)}
                </Text>
                <Text style={styles.vsText}> vs </Text>
                <Text style={{ color: BLUE_TEXT }}>
                  {t('蓝')} {formatShortPoints(blue.total)}
                </Text>
              </Text>
            ) : null}
          </View>
          <Pressable
            onPress={() => setExpanded(false)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={status === 'mic' ? t('收起连麦榜单') : t('收起 PK 榜单')}
            accessibilityState={{ expanded: true }}
            style={styles.iconBtn}
          >
            <MaterialCommunityIcons name="chevron-up" size={19} color="#E2E5EE" />
          </Pressable>
        </View>

        {grouped ? <View style={styles.expandedTrackWrap}>{renderTugBar(3)}</View> : null}

        <ScrollView bounces={false} contentContainerStyle={styles.list}>
          {ranked.slice(0, 6).map((m) => {
            const isRed = grouped && m.team === redTeamId;
            const ringColor = grouped
              ? isRed
                ? RED_ACCENT
                : BLUE_ACCENT
              : 'rgba(255,255,255,0.22)';
            const barFillColor = grouped
              ? isRed
                ? 'rgba(255,115,125,0.20)'
                : 'rgba(104,173,255,0.20)'
              : m.rank === 1
                ? 'rgba(255,214,102,0.16)'
                : 'rgba(255,255,255,0.10)';
            const barPct =
              m.value !== null && leaderValue > 0
                ? Math.max(4, Math.min(100, (m.value / leaderValue) * 100))
                : 0;
            const rColor = rankColor(m.rank);
            return (
              <Animated.View
                key={m.id}
                layout={reduceMotion ? undefined : LinearTransition.duration(220)}
                accessible
                accessibilityLabel={rowA11yLabel(m)}
                style={styles.rankRow}
              >
                {barPct > 0 ? (
                  <View
                    style={[
                      styles.rowFillBar,
                      { width: `${barPct}%`, backgroundColor: barFillColor },
                    ]}
                  />
                ) : null}
                <View style={styles.rankNumWrap}>
                  <Text style={[styles.rankNum, { color: rColor }]}>
                    {m.value === null ? '—' : m.tied ? `=${m.rank}` : String(m.rank)}
                  </Text>
                </View>
                <PkAvatar uri={safeAvatarUri(m.avatar)} name={m.name} ringColor={ringColor} />
                {grouped ? (
                  <View
                    style={[
                      styles.sideTag,
                      {
                        borderColor: isRed ? RED_ACCENT : BLUE_ACCENT,
                        backgroundColor: isRed
                          ? 'rgba(255,115,125,0.18)'
                          : 'rgba(104,173,255,0.18)',
                      },
                    ]}
                  >
                    <Text style={[styles.sideTagText, { color: isRed ? RED_TEXT : BLUE_TEXT }]}>
                      {isRed ? t('红') : t('蓝')}
                    </Text>
                  </View>
                ) : null}
                <View style={[styles.memberDetails, compact && styles.stack]}>
                  <View style={styles.nameWrap}>
                    <Text style={styles.nameText} numberOfLines={1}>
                      {m.name}
                    </Text>
                    {m.isHost ? (
                      <View style={styles.hostBadge}>
                        <Text style={styles.hostBadgeText}>{t('主')}</Text>
                      </View>
                    ) : null}
                    {m.tied ? <Text style={styles.tiedLabel}>{t('并列')}</Text> : null}
                  </View>
                  <Text style={styles.scoreText}>{formatPoints(m.value)}</Text>
                </View>
              </Animated.View>
            );
          })}
        </ScrollView>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    paddingHorizontal: 12,
    zIndex: 26,
  },
  pillCard: {
    width: '100%',
    maxWidth: 440,
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    overflow: 'hidden',
  },
  pillPressable: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
    paddingRight: 2,
    paddingVertical: 5,
    gap: 6,
  },
  pillContent: {
    flex: 1,
    gap: 3,
  },
  pillTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  pillSideText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  pillBarWrap: {
    flex: 1,
  },
  pillBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  wrap: { flexWrap: 'wrap' },
  fullLine: { flexBasis: '100%' },
  leaderChip: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minWidth: 0,
  },
  leaderRank: {
    color: GOLD,
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  leaderName: {
    flexShrink: 1,
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  leaderScore: {
    color: '#E2E5EE',
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  timerPill: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 6,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  timerPillUrgent: {
    backgroundColor: 'rgba(255,115,125,0.24)',
  },
  timerText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  timerTextUrgent: {
    color: RED_TEXT,
  },
  hostRankChip: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 6,
    backgroundColor: 'rgba(255,214,102,0.16)',
  },
  hostRankText: {
    color: GOLD,
    fontSize: 10,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  chevronWrap: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  expandedCard: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 16,
    borderCurve: 'continuous',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    paddingHorizontal: 10,
    paddingTop: 4,
    paddingBottom: 9,
  },
  expandedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 40,
    gap: 8,
  },
  expandedTitleRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    minWidth: 0,
  },
  pkBadgeText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  headerMatchup: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  vsText: {
    color: '#B8BCC8',
    fontWeight: '500',
  },
  iconBtn: {
    width: 44,
    height: 44,
    marginRight: -8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  expandedTrackWrap: {
    marginBottom: 7,
  },
  track: {
    flexDirection: 'row',
    overflow: 'hidden',
    backgroundColor: BLUE_ACCENT,
  },
  trackRedFill: {
    height: '100%',
    backgroundColor: RED_ACCENT,
  },
  list: {
    gap: 4,
  },
  rankRow: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 32,
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.05)',
    overflow: 'hidden',
  },
  rowFillBar: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
  },
  rankNumWrap: {
    minWidth: 20,
    alignItems: 'center',
  },
  rankNum: {
    fontSize: 12,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  avatarRing: {
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarFallback: {
    backgroundColor: '#2A2B36',
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarFallbackText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  sideTag: {
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    borderWidth: 0.75,
  },
  sideTagText: {
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 12,
  },
  memberDetails: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  nameWrap: {
    flexGrow: 1,
    flexShrink: 1,
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minWidth: 0,
  },
  nameText: {
    flexShrink: 1,
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  hostBadge: {
    paddingHorizontal: 4,
    paddingVertical: 1,
    borderRadius: 4,
    backgroundColor: 'rgba(255,214,102,0.22)',
  },
  hostBadgeText: {
    color: GOLD,
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 12,
  },
  tiedLabel: {
    color: '#D9DCE3',
    fontSize: 10,
    fontWeight: '600',
  },
  scoreText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  resultContent: { gap: 6 },
  stack: { flexDirection: 'column', alignItems: 'flex-start', gap: 3 },
  resultCard: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 16,
    borderCurve: 'continuous',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 10,
    gap: 6,
  },
  resultHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 40,
  },
  resultTitleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  resultOutcome: {
    flexShrink: 1,
    fontSize: 14,
    fontWeight: '800',
  },
  resultTotals: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sideScore: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  resultBarWrap: {
    flex: 1,
  },
  resultWinnerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  resultWinnerName: {
    flex: 1,
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
  mvpRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 2,
  },
  mvpLabel: {
    color: '#B8BCC8',
    fontSize: 11,
    fontWeight: '600',
  },
  mvpName: {
    flexShrink: 1,
    color: GOLD,
    fontSize: 11,
    fontWeight: '700',
  },
});
