import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import ScreenHeader, { getScreenHeaderOffset } from '../components/ScreenHeader';
import { useSafeAreaInsets } from '../hooks/useSafeAreaInsets';
import { GlassSurface } from '../components/GlassSurface';
import { useDockInset } from '../hooks/useDockInset';
import { useI18n } from '../i18n';
import { fontFamily, radii, usePalette, getPageBackground } from '../theme';

const DISCLAIMER_ITEMS = [
  '本应用为第三方非官方客户端，与上海丝芭文化传媒集团有限公司及其关联公司（含 SNH48、GNZ48、BEJ48、CKG48、CGT48 等）不存在任何隶属、授权、合作或关联关系。',
  '应用名称、商标、成员姓名、肖像、音频、视频、图片及其他内容的知识产权归丝芭文化及相关权利人所有；本应用仅提供公开信息的聚合与播放工具，不存储、不拥有、不传播上述内容。',
  '所有数据来源于公开接口及公开页面，仅供个人学习、研究和交流使用，不得用于任何商业用途、批量抓取、二次分发、恶意传播或其他侵犯他人合法权益的行为。',
  '使用者应遵守当地法律法规及官方平台服务条款；因使用本应用产生的任何直接或间接损失、法律责任由使用者自行承担，开发者不承担任何责任。',
  '本应用按 GPL-3.0 协议“按现状”提供，不提供任何明示或暗示的担保；如权利人认为内容侵权，请联系开发者删除或下架。',
  '请通过官方渠道（口袋48等）支持成员与官方内容。',
];

export default function DisclaimerScreen() {
  const navigation = useNavigation<any>();
  const palette = usePalette();
  const { t } = useI18n();
  const bottomInset = useDockInset(24, false, 'DisclaimerScreen');
  const insets = useSafeAreaInsets();
  const headerOffset = getScreenHeaderOffset(insets.top);
  return (
    <View style={[styles.container, { backgroundColor: getPageBackground() }]}>
      <ScreenHeader floating title={t('免责声明')} onBack={() => navigation.goBack()} />
      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingTop: headerOffset + 10, paddingBottom: bottomInset },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <GlassSurface role="card" radius={radii.lg} frostedOnly style={styles.card}>
          {DISCLAIMER_ITEMS.map((text, idx) => (
            <View
              key={idx}
              style={[
                styles.itemRow,
                idx > 0
                  ? {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: palette.innerStroke,
                    }
                  : null,
              ]}
            >
              <View style={[styles.badge, { backgroundColor: palette.tintSoft }]}>
                <Text style={[styles.badgeText, { color: palette.tint }]}>{idx + 1}</Text>
              </View>
              <Text
                style={[styles.body, { color: idx === 0 ? palette.label : palette.labelSecondary }]}
              >
                {text}
              </Text>
            </View>
          ))}
        </GlassSurface>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 10 },
  card: { paddingHorizontal: 16, paddingVertical: 6 },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: 13,
  },
  badge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
    flexShrink: 0,
  },
  badgeText: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    fontWeight: '800',
  },
  body: { flex: 1, fontSize: 13.5, fontFamily: fontFamily.system, lineHeight: 22 },
});
