import React, { useEffect, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import MaterialCommunityIcons from 'react-native-vector-icons/MaterialCommunityIcons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useI18n } from '../i18n';
import { usePalette, fontFamily } from '../theme';
import { ASR_CONSENT_MIN_SECONDS } from '../utils/asrRules';
import { ScalePressable } from './Motion';

interface Props {
  visible: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function AsrCloudConsentModal({ visible, onCancel, onConfirm }: Props) {
  const { t } = useI18n();
  const palette = usePalette();
  const insets = useSafeAreaInsets();
  const [remainingSec, setRemainingSec] = useState(ASR_CONSENT_MIN_SECONDS);
  const [scrolledBottom, setScrolledBottom] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setRemainingSec(ASR_CONSENT_MIN_SECONDS);
    setScrolledBottom(false);
    const id = setInterval(() => {
      setRemainingSec((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [visible]);

  const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    if (layoutMeasurement.height + contentOffset.y >= contentSize.height - 24) {
      setScrolledBottom(true);
    }
  };

  const handleContentSizeChange = (_w: number, h: number) => {
    // 若内容无需滚动即可完整展示，等待倒计时结束即可解锁
    if (h > 0 && h <= 320) {
      setScrolledBottom(true);
    }
  };

  const unlocked = remainingSec <= 0 && scrolledBottom;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onCancel}
    >
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onCancel} />
        <View
          style={[
            styles.card,
            {
              backgroundColor: palette.surfaceElevated,
              borderColor: palette.innerStroke,
              marginBottom: Math.max(16, insets.bottom),
            },
          ]}
        >
          <View style={styles.headerRow}>
            <View style={[styles.iconBadge, { backgroundColor: palette.tintSoft }]}>
              <MaterialCommunityIcons name="shield-check-outline" size={20} color={palette.tint} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: palette.label }]}>
                {t('云端语音转文字知情同意与免责声明')}
              </Text>
              <Text style={[styles.subTitle, { color: palette.labelSecondary }]}>
                {t('启用云端语音识别前，请完整阅读以下条款（需阅读满 {sec} 秒并滑至底部）', {
                  sec: ASR_CONSENT_MIN_SECONDS,
                })}
              </Text>
            </View>
          </View>

          <ScrollView
            style={[
              styles.scrollBox,
              { backgroundColor: palette.fill2, borderColor: palette.innerStroke },
            ]}
            contentContainerStyle={styles.scrollContent}
            onScroll={handleScroll}
            onContentSizeChange={handleContentSizeChange}
            scrollEventThrottle={100}
            showsVerticalScrollIndicator
          >
            <Text style={[styles.sectionHead, { color: palette.label }]}>
              {t('一、服务机制与音频处理流程')}
            </Text>
            <Text style={[styles.bodyText, { color: palette.labelSecondary }]}>
              {t(
                '1. 本功能为按需触发的可选工具。仅当您主动点击单条语音旁的「转文字」或「重转」按钮时，应用才会将该条语音在设备本地解码并转换为标准 16kHz 单声道 WAV 临时音频文件，由您的设备直接发送至您自行选定并配置 API Key 的第三方云端语音识别接口（如硅基流动 SiliconFlow、Groq 或您自定义的 OpenAI 兼容服务端）进行转写；解析完成后，临时音频文件将立即从本地清理，仅在本地缓存识别文本供您查阅。',
              )}
            </Text>

            <Text style={[styles.sectionHead, { color: palette.label }]}>
              {t('二、数据最小化与隐私保护声明')}
            </Text>
            <Text style={[styles.bodyText, { color: palette.labelSecondary }]}>
              {t(
                '2. 架构直连、无中转服务：本应用不架设、不运维任何开发者共享转码或代理中转服务器。所有云端识别请求均由您的设备与您指定的第三方服务商直接建立 HTTPS 通信，开发者无法接触、拦截或获取传输过程中的任何数据。',
              )}
            </Text>
            <Text style={[styles.bodyText, { color: palette.labelSecondary }]}>
              {t(
                '3. 数据最小化传输：发往云端识别接口的请求载荷严格限定为匿名化命名的单条音频文件、目标模型名称、输出格式及可选语言参数，绝不附带亦绝不上传您的口袋48登录凭证（Token）、账号 ID、成员资料、房间或会话上下文、翻牌提问文本及其他任何可关联个人身份的信息。本应用严格恪守零收集原则，绝不截留、上传、记录或留存用户的任何翻牌、私信及语音内容。',
              )}
            </Text>
            <Text style={[styles.bodyText, { color: palette.labelSecondary }]}>
              {t(
                '4. 凭证本地加密与私密场景隔离：您填写的个人 API Key 仅存储于本机系统级安全加密存储区域，不会同步至任何外部服务器。同时，本应用默认开启「翻牌 / 私信语音禁止上传云端」保护机制；如您对私密语音有完全离线处理需求，请保持该保护开关开启，或直接使用本应用内置的「本地离线插件」引擎（全程本地推理，无任何音频外发）。',
              )}
            </Text>

            <Text style={[styles.sectionHead, { color: palette.label }]}>
              {t('三、识别准确性与第三方服务免责条款')}
            </Text>
            <Text style={[styles.bodyText, { color: palette.labelSecondary }]}>
              {t(
                '5. 识别准确性免责：自动语音识别（ASR）受发音口音、环境底噪、背景音乐、演唱片段、语速及音频压缩损耗等客观因素制约，可能出现错字、漏字、断句偏差或识别异常。转写结果仅供参考，不构成任何事实依据、官方表述或正式凭证；因依赖、传播或引用转写文本而引发的任何误解、纠纷或损失，均由使用者自行承担。',
              )}
            </Text>
            <Text style={[styles.bodyText, { color: palette.labelSecondary }]}>
              {t(
                '6. 第三方服务与合规责任：云端识别服务的可用性、响应时延、调用配额、资费标准、内容审核及数据留存与隐私政策，均由您自行选择的第三方 API 服务提供商独立负责并受其服务条款约束，开发者不对第三方服务的稳定性、合法性及数据处理行为提供任何明示或暗示担保。使用者应自行确保所提交语音及所选服务商符合适用法律法规、平台规则及权利人授权要求，不得将转写结果用于商业用途、恶意传播或侵害他人合法权益。',
              )}
            </Text>

            <Text style={[styles.sectionHead, { color: palette.label }]}>
              {t('四、授权生效与撤回')}
            </Text>
            <Text style={[styles.bodyText, { color: palette.labelSecondary }]}>
              {t(
                '7. 点击下方「我已完整阅读并同意开启」即视为您已充分理解并自愿接受上述全部条款，并确认自行承担使用第三方云端接口的相关风险。您可随时前往「使用偏好 → 语音转文字」撤回授权并关闭云端模式、清除本机保存的 API Key 与转写缓存，或切换至完全离线的本地识别插件。',
              )}
            </Text>
          </ScrollView>

          <View style={styles.hintRow}>
            <MaterialCommunityIcons
              name={scrolledBottom ? 'check-circle-outline' : 'gesture-swipe-down'}
              size={14}
              color={scrolledBottom ? palette.success : palette.tint}
            />
            <Text
              style={[
                styles.hintText,
                { color: scrolledBottom ? palette.labelSecondary : palette.tint },
              ]}
            >
              {!scrolledBottom
                ? t('请先下滑阅读至条款底部')
                : remainingSec > 0
                  ? t('已阅读条款内容 · 剩余倒计时 {sec} 秒', { sec: remainingSec })
                  : t('已完成阅读要求，可选择同意开启')}
            </Text>
          </View>

          <View style={styles.btnRow}>
            <TouchableOpacity
              onPress={onCancel}
              activeOpacity={0.8}
              style={[styles.cancelBtn, { backgroundColor: palette.fill2 }]}
            >
              <Text style={[styles.cancelText, { color: palette.labelSecondary }]}>
                {t('暂不开启')}
              </Text>
            </TouchableOpacity>
            <ScalePressable
              disabled={!unlocked}
              onPress={onConfirm}
              pressedScale={0.97}
              style={[
                styles.confirmBtn,
                {
                  backgroundColor: unlocked ? palette.tint : palette.fill3,
                  opacity: unlocked ? 1 : 0.72,
                },
              ]}
            >
              <Text
                style={[
                  styles.confirmText,
                  { color: unlocked ? palette.onTint : palette.labelTertiary },
                ]}
              >
                {remainingSec > 0
                  ? t('请阅读 ({sec}s)', { sec: remainingSec })
                  : !scrolledBottom
                    ? t('请滑至底部')
                    : t('我已完整阅读并同意开启')}
              </Text>
            </ScalePressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.58)',
    justifyContent: 'center',
    paddingHorizontal: 18,
  },
  card: {
    borderRadius: 22,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
    padding: 18,
    maxHeight: '84%',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 12,
  },
  iconBadge: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 16,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
  subTitle: {
    fontSize: 11,
    fontFamily: fontFamily.system,
    marginTop: 2,
  },
  scrollBox: {
    maxHeight: 320,
    borderRadius: 14,
    borderCurve: 'continuous',
    borderWidth: StyleSheet.hairlineWidth,
  },
  scrollContent: {
    padding: 13,
    gap: 8,
  },
  sectionHead: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
    marginTop: 4,
  },
  bodyText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    lineHeight: 18,
  },
  hintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
  },
  hintText: {
    fontSize: 12,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  btnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 14,
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '600',
  },
  confirmBtn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmText: {
    fontSize: 13,
    fontFamily: fontFamily.system,
    fontWeight: '700',
  },
});
